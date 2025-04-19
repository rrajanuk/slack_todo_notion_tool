require('dotenv').config();
// Required bot scopes: channels:read, channels:history, channels:join, commands, chat:write, chat:write.public, users:read, reactions:read
const express = require('express');
const bodyParser = require('body-parser');
const crypto = require('crypto');
const axios = require('axios');
const { WebClient } = require('@slack/web-api');
const { createNotionTask } = require('./notion');
const { parseDueDate } = require('./dateParser');
const { connectDB, saveUserToken, getUserToken } = require('./db');

const app = express();
const port = process.env.PORT || 3000;

// Connect to Postgres DB when app starts
connectDB().catch(console.error);

// ──────────────────────────────────────────────────────────────
// 1. Helper functions
// ──────────────────────────────────────────────────────────────
// Function to test if a Slack token is valid
async function validateSlackToken(token) {
  if (!token) return { valid: false, reason: 'No token provided' };
  
  try {
    const testClient = new WebClient(token);
    const authResult = await testClient.auth.test();
    
    if (!authResult.ok) {
      return { 
        valid: false, 
        reason: authResult.error || 'Unknown error',
        details: authResult
      };
    }
    
    return {
      valid: true,
      user_id: authResult.user_id,
      user: authResult.user,
      team: authResult.team,
      scopes: authResult.response_metadata?.scopes || [],
      acceptedScopes: authResult.response_metadata?.accepted_scopes || []
    };
  } catch (error) {
    return {
      valid: false,
      reason: error.data?.error || error.message || 'Unknown error',
      error_code: error.code,
      details: error.data
    };
  }
}

// Helper function to build the task creation modal
function buildTaskModal(initialText) {
  return {
    type: 'modal',
    callback_id: 'create_task_submit',
    title: {
      type: 'plain_text',
      text: 'Create Notion Task'
    },
    submit: {
      type: 'plain_text',
      text: 'Create Task'
    },
    blocks: [
      {
        type: 'input',
        block_id: 'description_block',
        label: {
          type: 'plain_text',
          text: 'Description'
        },
        element: {
          type: 'plain_text_input',
          action_id: 'description',
          multiline: true,
          initial_value: initialText || ''
        }
      },
      {
        type: 'input',
        block_id: 'priority_block',
        label: {
          type: 'plain_text',
          text: 'Priority'
        },
        element: {
          type: 'static_select',
          action_id: 'priority',
          initial_option: {
            text: {
              type: 'plain_text',
              text: 'Medium'
            },
            value: 'Medium'
          },
          options: [
            {
              text: {
                type: 'plain_text',
                text: 'High 🔥'
              },
              value: 'High'
            },
            {
              text: {
                type: 'plain_text',
                text: 'Medium'
              },
              value: 'Medium'
            },
            {
              text: {
                type: 'plain_text',
                text: 'Low'
              },
              value: 'Low'
            }
          ]
        }
      },
      {
        type: 'input',
        block_id: 'due_date_block',
        optional: true,
        label: {
          type: 'plain_text',
          text: 'Due Date'
        },
        element: {
          type: 'datepicker',
          action_id: 'due_date',
          initial_date: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]
        }
      }
    ]
  };
}

// ──────────────────────────────────────────────────────────────
// 2. Capture the raw body so we can validate Slack signatures
// ──────────────────────────────────────────────────────────────
const rawBodySaver = (req, _res, buf, encoding) => {
  if (buf && buf.length) {
    req.rawBody = buf.toString(encoding || 'utf8');
  }
};

app.use(bodyParser.json({ verify: rawBodySaver }));
app.use(bodyParser.urlencoded({ extended: true, verify: rawBodySaver }));

// ──────────────────────────────────────────────────────────────
// 3. Slack bot client (fallback)
// ──────────────────────────────────────────────────────────────
const botClient = new WebClient(process.env.SLACK_BOT_TOKEN);

// ──────────────────────────────────────────────────────────────
// 4. Verify Slack signing secret (disable during first URL‑verify)
// ──────────────────────────────────────────────────────────────
function verifySlackRequest(req, res, next) {
  const ts = req.headers['x-slack-request-timestamp'];
  const sig = req.headers['x-slack-signature'];
  if (!ts || !sig) return next();

  if (Math.abs(Date.now() / 1000 - ts) > 60 * 5) {
    return res.status(400).send('Stale request');
  }

  const mySig =
    'v0=' +
    crypto
      .createHmac('sha256', process.env.SLACK_SIGNING_SECRET)
      .update(`v0:${ts}:${req.rawBody}`)
      .digest('hex');

  try {
    if (crypto.timingSafeEqual(Buffer.from(mySig), Buffer.from(sig))) {
      return next();
    }
  } catch (_) {}
  return res.status(400).send('Bad signature');
}

// ──────────────────────────────────────────────────────────────
// 5. OAuth install + callback (user‑level tokens)
// ──────────────────────────────────────────────────────────────
const redirectURI =
  process.env.OAUTH_REDIRECT ||
  `https://${process.env.HEROKU_APP_NAME || 'localhost'}.herokuapp.com/slack/oauth_redirect`;

app.get('/slack/install', (_req, res) => {
  const params = new URLSearchParams({
    client_id: process.env.SLACK_CLIENT_ID,
    scope: 'channels:history,groups:history,im:history,mpim:history,reactions:read,users:read,commands,chat:write,chat:write.public',
    user_scope: 'channels:history,groups:history,im:history,mpim:history,reactions:read,users:read',
    redirect_uri: redirectURI,
    state: crypto.randomBytes(8).toString('hex'),
  });
  res.redirect(`https://slack.com/oauth/v2/authorize?${params.toString()}`);
});

app.get('/slack/oauth_redirect', async (req, res) => {
  const { code, state } = req.query;

  try {
    // Verify state parameter (optional, skip if not using state)
    if (state && state !== process.env.OAUTH_STATE) {
      console.error('Invalid state parameter');
      return res.status(400).send('Authentication failed: Invalid state parameter');
    }

    const redirectURI = "https://fathomless-falls-52774-b4a9a959700b.herokuapp.com/slack/oauth_redirect";
    const result = await botClient.oauth.v2.access({
      client_id: process.env.SLACK_CLIENT_ID,
      client_secret: process.env.SLACK_CLIENT_SECRET,
      code,
      redirect_uri: redirectURI
    });

    // Critical logs for debugging
    console.log('Slack OAuth response:', JSON.stringify(result, null, 2));
    console.log('authed_user:', result.authed_user || 'Missing');
    console.log('access_token (workspace):', result.access_token ? 'Present' : 'Missing');
    console.log('authed_user.access_token (user):', result.authed_user?.access_token ? 'Present' : 'Missing');

    if (!result.ok) {
      console.error('Slack OAuth error:', result.error);
      return res.status(400).send(`
        <html>
          <head><title>Authentication Failed</title></head>
          <body>
            <h1>Authentication Failed</h1>
            <p>Slack OAuth error: ${result.error}</p>
            <p><a href="https://slack.com/oauth/v2/authorize?client_id=${process.env.SLACK_CLIENT_ID}&scope=channels:history,groups:history,im:history,mpim:history,reactions:read,channels:read,groups:read,im:read,mpim:read,users:read&redirect_uri=${redirectURI}">Try Again</a></p>
          </body>
        </html>
      `);
    }

    if (result.authed_user && result.authed_user.id && result.authed_user.access_token) {
      const userTokenValidation = await validateSlackToken(result.authed_user.access_token);
      console.log('User token validation:', JSON.stringify(userTokenValidation, null, 2));

      if (userTokenValidation.valid) {
        await saveUserToken(result.authed_user.id, result.authed_user.access_token);
        if (result.access_token) {
          const workspaceTokenValidation = await validateSlackToken(result.access_token);
          console.log('Workspace token validation:', JSON.stringify(workspaceTokenValidation, null, 2));
          if (workspaceTokenValidation.valid) {
            return res.send(`
              <html>
                <head><title>Authentication Fully Successful</title></head>
                <body>
                  <h1>Authentication Fully Successful!</h1>
                  <p>Both user and workspace tokens have been validated and saved. You can now use the wonder-woman reaction to create tasks.</p>
                  <p>Token types: User token, Workspace token</p>
                  <p>Scopes: ${userTokenValidation.scopes.join(', ')}, ${workspaceTokenValidation.scopes.join(', ')}</p>
                  <p>You can close this window now.</p>
                </body>
              </html>
            `);
          }
        }
        return res.send(`
          <html>
            <head><title>Authentication Successful</title></head>
            <body>
              <h1>Authentication Successful!</h1>
              <p>Your user token has been saved. You can now use the wonder-woman reaction to create tasks.</p>
              <p>Token type: User token</p>
              <p>Scopes: ${userTokenValidation.scopes.join(', ')}</p>
              <p>You can close this window now.</p>
            </body>
          </html>
        `);
      } else {
        console.error(`User token validation failed: ${userTokenValidation.reason}`, userTokenValidation);
        return res.status(400).send(`
          <html>
            <head><title>Authentication Failed</title></head>
            <body>
              <h1>Authentication Failed</h1>
              <p>User token validation failed: ${userTokenValidation.reason}</p>
              <p>Please try again and approve all requested permissions. <a href="https://slack.com/oauth/v2/authorize?client_id=${process.env.SLACK_CLIENT_ID}&scope=channels:history,groups:history,im:history,mpim:history,reactions:read,channels:read,groups:read,im:read,mpim:read,users:read&redirect_uri=${redirectURI}">Reauthorize</a></p>
            </body>
          </html>
        `);
      }
    }

    // Log why user token is missing
    console.error('Missing authed_user.access_token. authed_user:', result.authed_user || 'Missing');
    if (result.access_token) {
      const workspaceTokenValidation = await validateSlackToken(result.access_token);
      console.log('Workspace token validation:', JSON.stringify(workspaceTokenValidation, null, 2));

      if (workspaceTokenValidation.valid && result.authed_user && result.authed_user.id) {
        await saveUserToken(result.authed_user.id, result.access_token);
        // Notify user via DM
        await botClient.chat.postMessage({
          token: result.access_token,
          channel: result.authed_user.id,
          text: `Authentication partially successful. Only a workspace token was obtained. To enable full functionality in private channels, DMs, and MPIMs, please reauthorize: https://slack.com/oauth/v2/authorize?client_id=${process.env.SLACK_CLIENT_ID}&scope=channels:history,groups:history,im:history,mpim:history,reactions:read,channels:read,groups:read,im:read,mpim:read,users:read&redirect_uri=${redirectURI}`
        }).catch(err => console.error('Failed to send DM:', err));
        return res.send(`
          <html>
            <head><title>Authentication Partially Successful</title></head>
            <body>
              <h1>Authentication Partially Successful</h1>
              <p>Only a workspace token was obtained and validated. To use the wonder-woman reaction in private channels, DMs, or MPIMs, please reauthorize and approve all permissions.</p>
              <p>Token type: Workspace token</p>
              <p>Scopes: ${workspaceTokenValidation.scopes.join(', ')}</p>
              <p><a href="https://slack.com/oauth/v2/authorize?client_id=${process.env.SLACK_CLIENT_ID}&scope=channels:history,groups:history,im:history,mpim:history,reactions:read,channels:read,groups:read,im:read,mpim:read,users:read&redirect_uri=${redirectURI}">Reauthorize</a></p>
              <p>You can close this window after reauthorizing.</p>
            </body>
          </html>
        `);
      }
    }

    console.error('No valid tokens found in the response');
    return res.status(400).send(`
      <html>
        <head><title>Authentication Failed</title></head>
        <body>
          <h1>Authentication Failed</h1>
          <p>No valid token was found in the response. Please try again and ensure you approve all requested permissions.</p>
          <p>Error: No valid token found or validation failed</p>
          <p><a href="https://slack.com/oauth/v2/authorize?client_id=${process.env.SLACK_CLIENT_ID}&scope=channels:history,groups:history,im:history,mpim:history,reactions:read,channels:read,groups:read,im:read,mpim:read,users:read&redirect_uri=${redirectURI}">Reauthorize</a></p>
        </body>
      </html>
    `);
  } catch (error) {
    console.error('OAuth error details:', error);
    return res.status(500).send(`
      <html>
        <head><title>Authentication Error</title></head>
        <body>
          <h1>Authentication Error</h1>
          <p>An error occurred during authentication.</p>
          <p>Error: ${error.message}</p>
          <p><a href="https://slack.com/oauth/v2/authorize?client_id=${process.env.SLACK_CLIENT_ID}&scope=channels:history,groups:history,im:history,mpim:history,reactions:read,channels:read,groups:read,im:read,mpim:read,users:read&redirect_uri=${redirectURI}">Try Again</a></p>
        </body>
      </html>
    `);
  }
});

// ──────────────────────────────────────────────────────────────
// 6. Slack Events endpoint
// ──────────────────────────────────────────────────────────────
app.get('/slack/events', (_req, res) => {
  res
    .status(200)
    .send('Slack events endpoint is alive – send a POST with the JSON payload.');
});

app.post('/slack/events', verifySlackRequest, async (req, res) => {
  const { type, challenge, event } = req.body;

  if (type === 'url_verification') {
    return res.status(200).json({ challenge });
  }

  if (type === 'event_callback') {
    console.log('Received event:', JSON.stringify(event, null, 2));
    
    if (event?.type === 'reaction_added') {
      console.log(`Reaction received: "${event.reaction}" from user: ${event.user}`);
      
      // Check reaction type first
      if (event.reaction !== 'wonder-woman') {
        console.log(`Ignoring reaction "${event.reaction}" - not wonder-woman`);
        return res.sendStatus(200);
      }
      
      console.log(`✅ Wonder-Woman reaction detected from user: ${event.user}`);
      
      // Then check if user is authorized
      const userToken = getUserToken(event.user);
      if (!userToken) {
        console.log(`❌ User ${event.user} is not authorized - no token found`);
        return res.sendStatus(200);
      }
      
      // If we get here, both conditions are met
      console.log(`✅ Processing "wonder-woman" reaction from authorized user: ${event.user}`);
      
      try {
        await handleReactionAdded(event);
      } catch (error) {
        console.error('Error processing reaction:', error);
      }
    }
  }

  res.sendStatus(200);
});

// ──────────────────────────────────────────────────────────────
// 7. Slack Actions endpoint (Message Actions & Modal Submissions)
// ──────────────────────────────────────────────────────────────
app.post('/slack/actions', verifySlackRequest, async (req, res) => {
  let payload;
  try {
    payload = JSON.parse(req.body.payload);
  } catch (err) {
    return res.status(400).send('Invalid payload');
  }

  // Handle message action "Create Notion Task"
  if (payload.type === 'message_action' && payload.callback_id === 'create_task_action') {
    console.log('[ACTION] Received create_task_action from user:', payload.user.id);
    
    try {
      // Get the message text from the payload
      const messageText = payload.message.text || '';
      
      // Open a modal with the message text pre-filled
      await botClient.views.open({
        trigger_id: payload.trigger_id,
        view: buildTaskModal(messageText)
      });
      
      console.log('[ACTION] Opened task creation modal for user:', payload.user.id);
      return res.status(200).send('');
    } catch (error) {
      console.error('[ACTION] Error opening modal:', error);
      return res.status(500).send('Error opening modal');
    }
  }
  
  // Handle block actions from the Wonder-Woman reaction button
  if (payload.type === 'block_actions' && payload.actions && payload.actions.length > 0) {
    const action = payload.actions[0];
    
    if (action.action_id === 'open_task_modal_ww') {
      console.log('[WW] Handling button click from user:', payload.user.id);
      
      try {
        // Parse the value to get channel and timestamp
        const valueData = JSON.parse(action.value);
        const { channel, ts } = valueData;
        
        // Fetch the message text
        const fetchResult = await safeFetchMessage({ item: { channel, ts } });
        
        if (!fetchResult || !fetchResult.message) {
          console.error('[WW] Failed to fetch message for modal');
          return res.status(200).send('');
        }
        
        // Open the modal with the message text pre-filled
        await botClient.views.open({
          trigger_id: payload.trigger_id,
          view: buildTaskModal(fetchResult.message.text || '')
        });
        
        console.log('[WW] opened modal for user:', payload.user.id);
        return res.status(200).send('');
      } catch (error) {
        console.error('[WW] Error opening modal from button:', error);
        return res.status(200).send('');
      }
    }
  }
  
  // Handle modal submission
  if (payload.type === 'view_submission' && payload.view.callback_id === 'create_task_submit') {
    console.log('[MODAL] Received modal submission from user:', payload.user.id);
    
    try {
      // Extract values from the submitted view
      const description = payload.view.state.values.description_block.description.value || '';
      const priority = payload.view.state.values.priority_block.priority.selected_option.value;
      const dueDate = payload.view.state.values.due_date_block.due_date.selected_date;
      
      // Default due date to one week from now if not provided
      const defaultDue = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
        .toISOString()
        .split('T')[0];
      
      // Create the task object
      const task = {
        name: `Task from ${payload.user.name}`,
        description: description,
        assignee: payload.user.name,
        priority: priority,
        dueDate: dueDate || defaultDue,
        status: 'Not Started',
      };
      
      console.log('[MODAL] Creating Notion task:', task);
      
      // Create the task in Notion
      await createNotionTask(task);
      
      // Send an ephemeral confirmation message to the user
      await botClient.chat.postEphemeral({
        channel: payload.user.id,
        user: payload.user.id,
        text: "✅ Task created in Notion!"
      });
      
      console.log('[MODAL] Task created and confirmation sent to user:', payload.user.id);
      
      // Close the modal
      return res.status(200).send('');
    } catch (error) {
      console.error('[MODAL] Error creating task:', error);
      return res.status(500).json({
        response_action: 'errors',
        errors: {
          description_block: 'Error creating task. Please try again.'
        }
      });
    }
  }
  
  // Default response for unhandled actions
  return res.status(200).send('');
});

// ──────────────────────────────────────────────────────────────
// 8. Message Fetching and Reaction Handling
// ──────────────────────────────────────────────────────────────
// Helper function to safely fetch message with fallback to bot token if needed
async function safeFetchMessage(event) {
  const { channel, ts } = event.item;
  
  // Try with user token first
  const userToken = await getUserToken(event.user);
  if (userToken) {
    try {
      const userClient = new WebClient(userToken);
      const result = await userClient.conversations.history({
        channel,
        latest: ts,
        inclusive: true,
        limit: 1
      });
      
      if (result.messages && result.messages.length > 0) {
        return { message: result.messages[0], client: userClient };
      }
    } catch (error) {
      // Only log channel_not_found errors when falling back to bot token
      if (error.data?.error === 'channel_not_found') {
        console.log('[SAFE]', 'fallback to bot token', channel);
        const authorToken = getUserToken(event.item_user || message.user);
        if (authorToken && authorToken !== userToken) {
          try {
            const ac = new WebClient(authorToken);
            return await ac.conversations.history({
              channel: event.item.channel, latest: event.item.ts,
              inclusive: true, limit: 1
            });
          } catch (e) { /* ignore & fall through */ }
        }
      } else {
        console.log(`User token error: ${error.data?.error || error.message}`);
      }
    }
  }
  
  // Fall back to bot token
  try {
    // For public channels, try to join first if it's a not_in_channel error
    if (channel.startsWith('C')) {
      try {
        await botClient.conversations.join({ channel });
      } catch (joinError) {
        // Ignore join errors, we'll try to fetch anyway
      }
    }
    
    const result = await botClient.conversations.history({
      channel,
      latest: ts,
      inclusive: true,
      limit: 1
    });
    
    if (result.messages && result.messages.length > 0) {
      return { message: result.messages[0], client: botClient };
    }
  } catch (error) {
    if (error.data?.error === 'not_in_channel' && channel.startsWith('C')) {
      try {
        // Try to join the channel and fetch again
        await botClient.conversations.join({ channel });
        
        // Retry after joining
        const retryResult = await botClient.conversations.history({
          channel,
          latest: ts,
          inclusive: true,
          limit: 1
        });
        
        if (retryResult.messages && retryResult.messages.length > 0) {
          return { message: retryResult.messages[0], client: botClient };
        }
      } catch (retryError) {
        console.warn('[SAFE]', 'still unavailable after join attempt', channel);
      }
    } else {
      console.warn('[SAFE]', 'still unavailable', channel, error.data?.error || error.message);
    }
  }
  
  // If we get here, both attempts failed
  return null;
}

// Handle reaction added event
async function handleReactionAdded(event) {
  console.log(`[DEBUG] handleReactionAdded called for user ${event.user}, reaction ${event.reaction}`);
  
  // Send an ephemeral message with a button for wonder-woman reactions
  if (event.reaction === 'wonder-woman') {
    console.log(`[DEBUG] Preparing to send ephemeral message for wonder-woman reaction`);
    try {
      // Prepare the message with button
      const channelId = event.item.channel;
      const messageInfo = JSON.stringify({ 
        channel: event.item.channel, 
        ts: event.item.ts 
      });
      
      console.log(`[DEBUG] Sending ephemeral message to channel: ${channelId}, user: ${event.user}`);
      
      // Try with a simpler approach for the ephemeral message
      const ephemeralResult = await botClient.chat.postEphemeral({
        channel: channelId,
        user: event.user,
        text: "You added a Wonder-Woman reaction. Click the button to create a task in Notion.",
        blocks: [
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: "You added a Wonder-Woman reaction. Create a task in Notion?"
            }
          },
          {
            type: "actions",
            block_id: "wonder_woman_actions",
            elements: [
              {
                type: "button",
                text: {
                  type: "plain_text",
                  text: "Open Task Modal"
                },
                action_id: "open_task_modal_ww",
                value: messageInfo
              }
            ]
          }
        ]
      });
      
      console.log(`[WW] sent button to user: ${event.user}, for channel: ${channelId}`);
      console.log(`[DEBUG] Ephemeral message response:`, JSON.stringify(ephemeralResult, null, 2));
    } catch (error) {
      console.error('[WW] Error sending ephemeral message:', error);
      console.error('[WW] Error details:', error.message);
      
      // Try a simpler fallback approach if the first approach fails
      try {
        console.log('[WW] Attempting fallback method for ephemeral message');
        await botClient.chat.postEphemeral({
          channel: event.item.channel,
          user: event.user,
          text: "You added a Wonder-Woman reaction. Create a task in Notion?",
          attachments: [
            {
              text: "Click the button below to create a task",
              fallback: "Unable to create a task",
              callback_id: "open_task_modal_ww",
              actions: [
                {
                  name: "open_modal",
                  text: "Open Task Modal",
                  type: "button",
                  value: JSON.stringify({ 
                    channel: event.item.channel, 
                    ts: event.item.ts 
                  })
                }
              ]
            }
          ]
        });
        console.log('[WW] Sent fallback ephemeral message successfully');
      } catch (fallbackError) {
        console.error('[WW] Fallback ephemeral message also failed:', fallbackError.message);
      }
    }
  }
  
  // Attempt to fetch the message
  console.log(`[DEBUG] Attempting to fetch message for reaction event`);
  const fetchResult = await safeFetchMessage(event);
  
  if (!fetchResult) {
    console.log('Failed to fetch message for reaction event, but sending prompt to open modal.');
    return;
  }
  
  const { message, client } = fetchResult;
  console.log(`[DEBUG] Successfully fetched message, processing for task creation`);
  return await processMessage(event, message, client);
}

// Create a task with minimal information when we can't access the full message
async function createMinimalTask(event, client) {
  try {
    // Try to get user info if possible
    let userName = 'Unknown User';
    try {
      const userInfo = await client.users.info({ user: event.item_user || event.user });
      userName = userInfo.user.real_name || userInfo.user.name || 'Unknown User';
    } catch (error) {
      console.log(`Couldn't retrieve user info: ${error.message}`);
    }
    
    const defaultDue = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
      .toISOString()
      .split('T')[0];
    
    const task = {
      name: `Task from Slack (minimal info)`,
      description: `Reaction added to a message in channel: ${event.item.channel}\nTimestamp: ${event.item.ts}\nReaction: ${event.reaction}\nReacted by: ${event.user}`,
      assignee: userName,
      dueDate: defaultDue,
      priority: 'Medium',
      status: 'Not Started',
    };
    
    console.log('Creating Notion task with minimal info:', task);
    return await createNotionTask(task);
  } catch (error) {
    console.error('Error creating minimal task:', error);
    throw error;
  }
}

// Helper function to process a message and create a Notion task
async function processMessage(event, message, client) {
  try {
    let assignee = "Unknown User";
    
    try {
      const userInfo = await client.users.info({ user: message.user });
      assignee = userInfo.user.real_name || userInfo.user.name || "Unknown User";
    } catch (userError) {
      console.log(`Couldn't retrieve user info: ${userError.message}`);
    }

    const parsedDue = parseDueDate(message.text);
    const defaultDue = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
      .toISOString()
      .split('T')[0];

    const task = {
      name: `Task from Slack: ${message.text.slice(0, 50)}${message.text.length > 50 ? '…' : ''}`,
      description: `Original message: ${message.text}\n\nChannel: ${event.item.channel}\nTimestamp: ${event.item.ts}`,
      assignee: assignee,
      dueDate: parsedDue || defaultDue,
      priority: 'Medium',
      status: 'Not Started',
    };

    return await createNotionTask(task);
  } catch (error) {
    console.error('Error processing full message:', error);
    return await createMinimalTask(event, client);
  }
}

// ──────────────────────────────────────────────────────────────
// 9. Root health‑check & server start
// ──────────────────────────────────────────────────────────────
app.get('/', (_req, res) => res.send('Slack‑Notion Integration Bot is running!'));

app.listen(port, () => console.log(`Server listening on port ${port}`));
