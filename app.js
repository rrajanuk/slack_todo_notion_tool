require('dotenv').config();
// Required bot scopes: channels:read, channels:history, channels:join, commands, chat:write, chat:write.public, users:read, reactions:read
const express = require('express');
const bodyParser = require('body-parser');
const crypto = require('crypto');
const axios = require('axios');
const { WebClient } = require('@slack/web-api');
const { createNotionTask } = require('./notion');
const { parseDueDate } = require('./dateParser');
const { connectDB, saveUserToken, getUserToken, deleteUserToken } = require('./db');

const app = express();
const port = process.env.PORT || 3000;

// Connect to Postgres DB when app starts
connectDB().catch(console.error);

// Simple in-memory cache to prevent duplicate event processing
const recentEvents = new Map();
const EVENT_CACHE_TTL = 5 * 60 * 1000; // 5 minutes TTL for cached events (increased from 60 seconds)

// Helper function to generate a unique key for an event
function getEventKey(event) {
  const key = `${event.user}_${event.item.channel}_${event.item.ts}_${event.reaction}`;
  return key;
}

// Helper function to check if we've recently processed this event
function isDuplicateEvent(event) {
  const eventKey = getEventKey(event);
  const cachedTime = recentEvents.get(eventKey);
  
  if (cachedTime) {
    const ageMs = Date.now() - cachedTime;
    console.log(`[DEBUG] Found cached event: ${eventKey}, age: ${(ageMs/1000).toFixed(1)} seconds`);
    
    if (ageMs < EVENT_CACHE_TTL) {
      console.log(`[DEBUG] Detected duplicate event: ${eventKey}, within TTL window of ${EVENT_CACHE_TTL/1000} seconds`);
      return true;
    } else {
      console.log(`[DEBUG] Event found but expired (older than ${EVENT_CACHE_TTL/1000} seconds), treating as new`);
    }
  }
  
  // Store this event in the cache
  recentEvents.set(eventKey, Date.now());
  console.log(`[DEBUG] Stored new event in cache: ${eventKey}, cache size: ${recentEvents.size}`);
  
  // Clean up old entries periodically
  if (recentEvents.size > 500) { // Reduced threshold to clean up more frequently
    console.log(`[DEBUG] Cache size threshold reached (${recentEvents.size} > 500), cleaning up old entries`);
    const now = Date.now();
    let cleanedCount = 0;
    
    for (const [key, timestamp] of recentEvents.entries()) {
      if ((now - timestamp) > EVENT_CACHE_TTL) {
        recentEvents.delete(key);
        cleanedCount++;
      }
    }
    
    console.log(`[DEBUG] Cleaned up ${cleanedCount} expired entries from cache, new size: ${recentEvents.size}`);
  }
  
  return false;
}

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
        // Save token with team ID
        await saveUserToken(result.authed_user.id, result.authed_user.access_token, result.team.id);
        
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
                  <p><small>If you ever want to uninstall this app, visit <a href="/slack/uninstall">the uninstall page</a>.</small></p>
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
              <p><small>If you ever want to uninstall this app, visit <a href="/slack/uninstall">the uninstall page</a>.</small></p>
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
    
    // Handle app_uninstalled event
    if (event?.type === 'app_uninstalled') {
      console.log('App uninstalled from workspace');
      try {
        // Clean up user tokens for this workspace
        const teamId = event.team_id;
        await cleanupWorkspaceData(teamId);
        console.log(`Successfully cleaned up data for workspace: ${teamId}`);
      } catch (error) {
        console.error('Error cleaning up workspace data:', error);
      }
      return res.sendStatus(200);
    }
    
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
      await createNotionTask(payload.user.name, task, payload.user.id);
      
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

// Helper function to check if a channel is accessible
async function isChannelAccessible(channelId, client) {
  // Don't try to access non-channel IDs or empty IDs
  if (!channelId || !channelId.startsWith('C')) {
    return false;
  }

  try {
    // Try to get info about the channel
    await client.conversations.info({ channel: channelId });
    return true;
  } catch (error) {
    // If we get channel_not_found, not_in_channel, or any other error, channel is not accessible
    console.log(`[DEBUG] Channel ${channelId} is not accessible: ${error.data?.error || error.message}`);
    return false;
  }
}

// Handle reaction added event
async function handleReactionAdded(event) {
  console.log(`[DEBUG] handleReactionAdded called for user ${event.user}, reaction ${event.reaction}`);
  
  // Only process "wonder-woman" reactions
  if (event.reaction !== 'wonder-woman') {
    console.log(`[DEBUG] Ignoring non-wonder-woman reaction: ${event.reaction}`);
    return;
  }
  
  // Check if this is a duplicate event we've processed recently
  if (isDuplicateEvent(event)) {
    console.log(`[DEBUG] Skipping duplicate wonder-woman reaction from user ${event.user}`);
    return;
  }
  
  console.log(`[DEBUG] Wonder-Woman reaction detected from user: ${event.user}`);
  
  // Flag to track if task was successfully created
  let taskCreated = false;
  
  // Check if user is authorized (has a valid token)
  const userToken = await getUserToken(event.user);
  if (!userToken) {
    console.log(`[DEBUG] User ${event.user} is not authorized - no token found. Skipping reaction processing.`);
    // Simply skip unauthorized users without trying to send any messages
    return;
  }
  
  // Create a client with the user's token for user-specific API calls
  const userClient = new WebClient(userToken);
  
  try {
    // Get user information to use as the database name and for task assignment
    const userInfo = await userClient.users.info({ user: event.user });
    const userName = userInfo.user.real_name || userInfo.user.name || event.user;
    console.log(`[DEBUG] Processing reaction for user: ${userName} (${event.user})`);
    
    // Step 1: Attempt to fetch the original message
    console.log(`[DEBUG] Attempting to fetch message from channel: ${event.item.channel}, ts: ${event.item.ts}`);
    
    let messageText = null;
    let messageError = null;
    
    try {
      // Try to fetch the message using the user's token first
      const result = await userClient.conversations.history({
        channel: event.item.channel,
        latest: event.item.ts,
        inclusive: true,
        limit: 1
      });
      
      if (result.messages && result.messages.length > 0) {
        messageText = result.messages[0].text;
        console.log(`[DEBUG] Successfully fetched message: "${messageText.slice(0, 50)}${messageText.length > 50 ? '...' : ''}"`);
      } else {
        console.log(`[DEBUG] No messages found in the response`);
        messageError = "No messages found in the response";
      }
    } catch (fetchError) {
      console.error(`[ERROR] Failed to fetch message: ${fetchError.message}`);
      messageError = fetchError.message;
      
      // Improve error logging for Slack API errors
      if (fetchError.data?.error === 'channel_not_found') {
        console.error('[ERROR] Slack channel not found:', event.item.channel);
      } else if (fetchError.data?.error === 'not_in_channel') {
        console.error('[ERROR] User not in channel:', event.item.channel);
      } else if (fetchError.data?.error === 'missing_scope') {
        console.error('[ERROR] Missing required Slack scope for user token:', fetchError.data?.needed);
      } else {
        console.error('[ERROR] Unexpected Slack API error:', fetchError.message);
      }
      
      // Try with bot token as fallback for public channels
      if (event.item.channel.startsWith('C')) {
        try {
          console.log(`[DEBUG] Attempting to fetch with bot token as fallback`);
          
          // Try to join the channel first if we're not in it
          try {
            await botClient.conversations.join({ channel: event.item.channel });
          } catch (joinError) {
            console.log(`[DEBUG] Join attempt result: ${joinError.message}`);
            if (joinError.data?.error) {
              console.error('[ERROR] Failed to join channel:', joinError.data.error);
            }
          }
          
          const botResult = await botClient.conversations.history({
            channel: event.item.channel,
            latest: event.item.ts,
            inclusive: true,
            limit: 1
          });
          
          if (botResult.messages && botResult.messages.length > 0) {
            messageText = botResult.messages[0].text;
            console.log(`[DEBUG] Successfully fetched message with bot token: "${messageText.slice(0, 50)}${messageText.length > 50 ? '...' : ''}"`);
          }
        } catch (botFetchError) {
          console.error(`[ERROR] Bot token fallback also failed: ${botFetchError.message}`);
          if (botFetchError.data?.error) {
            console.error('[ERROR] Bot token error type:', botFetchError.data.error);
          }
        }
      }
    }
    
    // Step 2: Based on message fetch result, either create a task or prompt the user
    if (messageText) {
      // Message fetch was successful, create a Notion task
      
      // Calculate due date (2 days from now)
      const dueDate = new Date();
      dueDate.setDate(dueDate.getDate() + 2);
      const formattedDueDate = dueDate.toISOString().split('T')[0];
      
      // Create task object with the fetched message
      const task = {
        name: `Task from Slack: ${messageText.slice(0, 50)}${messageText.length > 50 ? '…' : ''}`,
        description: `Original message: ${messageText}\n\nChannel: ${event.item.channel}\nTimestamp: ${event.item.ts}\nCreated by: ${userName}`,
        assignee: userName, // Use the user's name for the assignee and database name
        dueDate: formattedDueDate,
        priority: 'Medium',
        status: 'Not Started',
        userId: event.user, // Pass the user ID for database lookup
      };
      
      console.log(`[DEBUG] Creating Notion task with message content`);
      
      try {
        // Create the task in Notion using the user's personal database
        await createNotionTask(userName, task, event.user);
        taskCreated = true; // Set flag to indicate task was created
        
        // Skip sending messages if we can't access the channel anymore
        // Check channel accessibility before attempting to send confirmation
        if (await isChannelAccessible(event.item.channel, botClient)) {
          try {
            await botClient.chat.postEphemeral({
              channel: event.item.channel,
              user: event.user,
              text: `✅ Task successfully created in your Notion database!\n*Name:* ${task.name}\n*Due Date:* ${task.dueDate}`,
            });
            console.log(`[DEBUG] Task creation confirmation sent to user ${userName}`);
          } catch (confirmError) {
            // Only log the error but don't fail the overall process
            console.error('[ERROR] Failed to send confirmation message:', confirmError.message);
            if (confirmError.data?.error === 'channel_not_found') {
              console.error('[ERROR] Channel not found when sending confirmation:', event.item.channel);
            } else {
              console.error('[ERROR] Unexpected Slack API error:', confirmError.message);
            }
          }
        } else {
          console.log(`[DEBUG] Skipping confirmation message - channel ${event.item.channel} is not accessible`);
        }
        
        console.log(`[DEBUG] Task created successfully for user ${userName}`);
      } catch (notionError) {
        console.error(`[ERROR] Notion API error: ${notionError.message}`);
        
        // Handle specific Notion API errors
        let errorMessage = `Error creating task: ${notionError.message}`;
        
        if (notionError.code === 'object_not_found') {
          errorMessage = "Could not find your personal database in Notion. A new one will be created for you.";
        } else if (notionError.code === 'validation_error') {
          errorMessage = "There was an issue with the task data. The system will attempt to fix this automatically.";
        }
        
        // Only attempt to send error message if task wasn't created and channel is accessible
        if (!taskCreated && await isChannelAccessible(event.item.channel, botClient)) {
          try {
            await botClient.chat.postEphemeral({
              channel: event.item.channel,
              user: event.user,
              text: `⚠️ ${errorMessage}\nPlease try again or contact an administrator if the issue persists.`
            });
          } catch (notionErrMsgError) {
            console.error('[ERROR] Failed to send Notion error message:', notionErrMsgError.message);
          }
        }
      }
    } else if (!taskCreated) {
      // Message fetch failed AND no task was created, send an ephemeral message to collect task details manually
      // Only if the channel is still accessible
      if (await isChannelAccessible(event.item.channel, botClient)) {
        console.log(`[DEBUG] Message fetch failed, sending ephemeral message to collect task details`);
        
        try {
          await botClient.chat.postEphemeral({
            channel: event.item.channel,
            user: event.user,
            text: `I couldn't fetch the original message (Error: ${messageError || "Unknown error"}). Would you like to create a task manually?`,
            blocks: [
              {
                type: "section",
                text: {
                  type: "mrkdwn",
                  text: `⚠️ *Unable to fetch message content*\nI couldn't access the original message. Would you like to create a task manually?`
                }
              },
              {
                type: "actions",
                block_id: "manual_task_actions",
                elements: [
                  {
                    type: "button",
                    text: {
                      type: "plain_text",
                      text: "Create Task Manually"
                    },
                    action_id: "open_task_modal_ww",
                    value: JSON.stringify({ 
                      channel: event.item.channel, 
                      ts: event.item.ts,
                      error: messageError || "Unknown error"
                    }),
                    style: "primary"
                  }
                ]
              }
            ]
          });
        } catch (ephemeralError) {
          console.error('[ERROR] Failed to send manual task creation prompt:', ephemeralError.message);
          if (ephemeralError.data?.error === 'channel_not_found') {
            console.error('[ERROR] Channel not found when sending manual prompt:', event.item.channel);
          } else {
            console.error('[ERROR] Unexpected Slack API error:', ephemeralError.message);
          }
        }
      } else {
        console.log(`[DEBUG] Skipping manual task prompt - channel ${event.item.channel} is not accessible`);
      }
    }
  } catch (error) {
    console.error(`[ERROR] Unexpected error in handleReactionAdded: ${error.message}`);
    
    // Send a generic error message to the user only if task wasn't created and channel is accessible
    if (!taskCreated && await isChannelAccessible(event.item.channel, botClient)) {
      try {
        await botClient.chat.postEphemeral({
          channel: event.item.channel,
          user: event.user,
          text: `❌ An unexpected error occurred: ${error.message}\nPlease try again or contact an administrator.`
        });
      } catch (msgError) {
        console.error(`[ERROR] Failed to send error message: ${msgError.message}`);
      }
    }
  }
}

// Helper function to clean up workspace data
async function cleanupWorkspaceData(teamId) {
  try {
    // Get all users from this workspace
    const result = await pool.query('SELECT user_id FROM user_tokens WHERE team_id = $1', [teamId]);
    
    // Delete tokens for each user in this workspace
    if (result.rows.length > 0) {
      let successCount = 0;
      let failCount = 0;
      
      for (const row of result.rows) {
        const userId = row.user_id;
        const deleteResult = await deleteUserToken(userId);
        
        if (deleteResult.success) {
          successCount++;
        } else {
          failCount++;
          console.error(`Failed to delete token for user ${userId}: ${deleteResult.error}`);
        }
      }
      
      console.log(`Deleted tokens for ${successCount} users from workspace ${teamId} (${failCount} failed)`);
    } else {
      console.log(`No users found for workspace ${teamId}`);
    }
  } catch (error) {
    console.error('Error cleaning up workspace data:', error);
    throw error;
  }
}

// ──────────────────────────────────────────────────────────────
// 9. Root health‑check & server start
// ──────────────────────────────────────────────────────────────

// Add uninstall endpoint
app.get('/slack/uninstall', async (req, res) => {
  const userId = req.query.user_id;
  let uninstallStatus = null;
  
  // If there's a user_id, attempt to delete the token
  if (userId) {
    try {
      uninstallStatus = await deleteUserToken(userId);
      console.log(`Uninstall request for user ${userId} processed:`, uninstallStatus);
    } catch (error) {
      console.error(`Error processing uninstall for user ${userId}:`, error);
      uninstallStatus = { success: false, error: error.message };
    }
  }
  
  // Render the appropriate page based on the status
  if (uninstallStatus && uninstallStatus.success) {
    // Successful uninstallation
    res.send(`
      <html>
        <head>
          <title>Slack-Notion Integration Uninstalled</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; max-width: 600px; margin: 40px auto; padding: 0 20px; }
            .success { color: #2EB67D; font-weight: bold; }
            .message { background: #F8F8F8; padding: 20px; border-radius: 5px; margin: 20px 0; }
          </style>
        </head>
        <body>
          <h1>Uninstallation Complete</h1>
          <div class="message">
            <p class="success">✓ Your Slack-Notion integration has been removed. All associated data has been cleared.</p>
            <p>Your existing Notion tasks and databases remain untouched.</p>
          </div>
          <p>If you'd like to reinstall the app in the future, you can visit our <a href="/">homepage</a>.</p>
        </body>
      </html>
    `);
  } else if (uninstallStatus && !uninstallStatus.success) {
    // Failed uninstallation with specific error
    res.send(`
      <html>
        <head>
          <title>Uninstall Error</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; max-width: 600px; margin: 40px auto; padding: 0 20px; }
            .error { color: #E01E5A; font-weight: bold; }
            .message { background: #F8F8F8; padding: 20px; border-radius: 5px; margin: 20px 0; }
            .button { display: inline-block; padding: 12px 24px; background: #E01E5A; color: white; text-decoration: none; border-radius: 4px; margin: 20px 0; }
            .button:hover { background: #C41E5A; }
          </style>
        </head>
        <body>
          <h1>Uninstall Error</h1>
          <div class="message">
            <p class="error">There was an error uninstalling the Slack-Notion integration:</p>
            <p>${uninstallStatus.error}</p>
          </div>
          <p>You can still uninstall the app from your Slack workspace:</p>
          <a href="https://slack.com/apps/manage" class="button">Manage Slack Apps</a>
        </body>
      </html>
    `);
  } else {
    // Initial uninstall page (no user_id provided yet)
    res.send(`
      <html>
        <head>
          <title>Uninstall Slack-Notion Integration</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; max-width: 600px; margin: 40px auto; padding: 0 20px; }
            .button { display: inline-block; padding: 12px 24px; background: #E01E5A; color: white; text-decoration: none; border-radius: 4px; margin: 20px 0; }
            .button:hover { background: #C41E5A; }
            .warning { color: #E01E5A; }
            .message { background: #F8F8F8; padding: 20px; border-radius: 5px; margin: 20px 0; }
          </style>
        </head>
        <body>
          <h1>Uninstall Slack-Notion Integration</h1>
          <div class="message">
            <p>Uninstalling this integration will:</p>
            <ul>
              <li>Remove the app from your Slack workspace</li>
              <li>Delete your tokens and connection data from our database</li>
              <li>Stop any new tasks from being created via Slack reactions</li>
            </ul>
            <p class="warning">⚠️ Note: Your existing Notion tasks and databases will remain unchanged.</p>
          </div>
          <p>To complete the uninstallation process, click the button below:</p>
          <a href="https://slack.com/apps/manage" class="button">Uninstall from Slack</a>
          <p><small>After removing the app from Slack, you'll be redirected back here to confirm your data has been cleared.</small></p>
        </body>
      </html>
    `);
  }
});

// Direct uninstall endpoint - for programmatic uninstalls
app.post('/slack/uninstall/user', async (req, res) => {
  const userId = req.body.user_id;
  
  if (!userId) {
    return res.status(400).json({
      success: false,
      error: 'Missing user_id parameter'
    });
  }
  
  try {
    const result = await deleteUserToken(userId);
    
    if (result.success) {
      console.log(`User ${userId} successfully uninstalled via direct endpoint`);
      return res.status(200).json({
        success: true,
        message: 'User successfully uninstalled'
      });
    } else {
      console.error(`Failed to uninstall user ${userId} via direct endpoint: ${result.error}`);
      return res.status(404).json({
        success: false,
        error: result.error
      });
    }
  } catch (error) {
    console.error(`Error uninstalling user ${userId} via direct endpoint:`, error);
    return res.status(500).json({
      success: false,
      error: 'Internal server error'
    });
  }
});

app.get('/', (_req, res) => {
  res.send(`
    <html>
      <head>
        <title>Slack-Notion Integration</title>
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; max-width: 600px; margin: 40px auto; padding: 0 20px; }
          .links { margin-top: 30px; }
          .links a { display: inline-block; margin-right: 20px; }
        </style>
      </head>
      <body>
        <h1>Slack-Notion Integration Bot</h1>
        <p>This integration allows you to create Notion tasks from Slack messages by adding the :wonder-woman: reaction.</p>
        
        <div class="links">
          <a href="/slack/install">Install App</a> | 
          <a href="/slack/uninstall">Uninstall App</a>
        </div>
      </body>
    </html>
  `);
});

app.listen(port, () => console.log(`Server listening on port ${port}`));
