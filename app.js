require('dotenv').config();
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
    scope: 'channels:history,groups:history,im:history,mpim:history,reactions:read,users:read',
    user_scope: 'channels:history,groups:history,im:history,mpim:history,reactions:read,users:read',
    redirect_uri: redirectURI,
    state: crypto.randomBytes(8).toString('hex'),
  });
  res.redirect(`https://slack.com/oauth/v2/authorize?${params.toString()}`);
});

app.get('/slack/oauth_redirect', async (req, res) => {
  const { code } = req.query;
  
  try {
    const redirectURI = "https://fathomless-falls-52774-b4a9a959700b.herokuapp.com/slack/oauth_redirect";
    const result = await botClient.oauth.v2.access({
      client_id: process.env.SLACK_CLIENT_ID,
      client_secret: process.env.SLACK_CLIENT_SECRET,
      code,
      redirect_uri: redirectURI
    });

    if (!result.ok) {
      console.error('Slack OAuth error:', result.error);
      return res.status(400).send(`Authentication failed: ${result.error}`);
    }

    if (result.authed_user && result.authed_user.id && result.authed_user.access_token) {
      const userTokenValidation = await validateSlackToken(result.authed_user.access_token);
      
      if (userTokenValidation.valid) {
        await saveUserToken(result.authed_user.id, result.authed_user.access_token);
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
        console.error(`User token validation failed: ${userTokenValidation.reason}`);
      }
    }
    
    if (result.access_token) {
      const workspaceTokenValidation = await validateSlackToken(result.access_token);
      
      if (workspaceTokenValidation.valid && result.authed_user && result.authed_user.id) {
        await saveUserToken(result.authed_user.id, result.access_token);
        return res.send(`
          <html>
            <head><title>Authentication Partially Successful</title></head>
            <body>
              <h1>Authentication Partially Successful</h1>
              <p>Only a workspace token was obtained and validated. For best results, please reinstall the app and ensure you approve all permissions.</p>
              <p>Token type: Workspace token</p>
              <p>Scopes: ${workspaceTokenValidation.scopes.join(', ')}</p>
              <p>You can close this window now.</p>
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
        </body>
      </html>
    `);
  } catch (error) {
    console.error('OAuth error details:', error);
    res.status(500).send(`
      <html>
        <head><title>Authentication Error</title></head>
        <body>
          <h1>Authentication Error</h1>
          <p>An error occurred during authentication.</p>
          <p>Error: ${error.message}</p>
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
    // Log detailed information about all incoming events
    console.log('Event received:', {
      event_type: event?.type,
      event_user: event?.user,
      event_source: req.body.event_context || 'unknown',
      channel_type: event?.item?.channel?.startsWith('D') ? 'DM' : 
                  event?.item?.channel?.startsWith('C') ? 'public channel' : 'unknown',
      item: event?.item,
      authorizations: req.body.authorizations
    });

    if (event?.type === 'reaction_added') {
      // Check reaction type first
      if (event.reaction !== 'wonder-woman') {
        console.log(`❌ Ignoring reaction - Expected "wonder-woman" but received "${event.reaction}" from user ${event.user}`);
        return res.sendStatus(200);
      }

      // Then check if user is authorized
      const userToken = getUserToken(event.user);
      if (!userToken) {
        console.log(`❌ Ignoring reaction - Unauthorized user ${event.user} used the correct "wonder-woman" emoji`);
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
// 7. Reaction handler
// ──────────────────────────────────────────────────────────────
async function handleReactionAdded(event) {
  const userToken = await getUserToken(event.user);
  
  if (!userToken) {
    console.log(`No token found for user ${event.user}. User needs to install the app.`);
    return;
  }
  
  const tokenValidation = await validateSlackToken(userToken);
  if (!tokenValidation.valid) {
    console.log(`Invalid token for user ${event.user}: ${tokenValidation.reason}`);
    console.log('User should reinstall the app to refresh their token.');
    return;
  }
  
  const userClient = new WebClient(userToken);
  let message = null;
  
  try {
    const historyResult = await userClient.conversations.history({
      channel: event.item.channel,
      latest: event.item.ts,
      inclusive: true,
      limit: 1,
    });
    
    if (historyResult.messages && historyResult.messages.length > 0) {
      message = historyResult.messages[0];
      return await processMessage(event, message, userClient);
    } else {
      try {
        const channelInfo = await userClient.conversations.info({ channel: event.item.channel });
        const membersList = await userClient.conversations.members({ 
          channel: event.item.channel,
          limit: 1000
        });
        
        const isMember = membersList.members.includes(event.user);
        if (!isMember) {
          console.log(`User needs to join the channel to access messages`);
        }
      } catch (channelError) {
        console.log(`Error checking channel membership: ${channelError.message}`);
      }
    }
  } catch (error) {
    console.error(`Error using user token:`, error);
    if (error.data?.error === 'invalid_auth' || error.data?.error === 'token_expired') {
      console.log(`Invalid or expired token for user ${event.user}. User should reinstall the app.`);
    }
    
    if (error.data?.error === 'not_in_channel') {
      console.log(`User ${event.user} is not in channel ${event.item.channel}. They need to join the channel.`);
    }
    
    if (error.data?.error === 'channel_not_found') {
      console.log(`Channel ${event.item.channel} not found. It may be private or deleted.`);
    }
  }
  
  console.log('Could not process message. User may need to reinstall the app with proper permissions or join the channel.');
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
// 8. Root health‑check & server start
// ──────────────────────────────────────────────────────────────
app.get('/', (_req, res) => res.send('Slack‑Notion Integration Bot is running!'));

app.listen(port, () => console.log(`Server listening on port ${port}`));
