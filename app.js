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
// 1. Capture the raw body so we can validate Slack signatures
// ──────────────────────────────────────────────────────────────
const rawBodySaver = (req, _res, buf, encoding) => {
  if (buf && buf.length) {
    req.rawBody = buf.toString(encoding || 'utf8');
  }
};

app.use(bodyParser.json({ verify: rawBodySaver }));
app.use(bodyParser.urlencoded({ extended: true, verify: rawBodySaver }));

// ──────────────────────────────────────────────────────────────
// 2. Slack bot client (fallback)
// ──────────────────────────────────────────────────────────────
const botClient = new WebClient(process.env.SLACK_BOT_TOKEN);

// ──────────────────────────────────────────────────────────────
// 3. Verify Slack signing secret (disable during first URL‑verify)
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
// 4. OAuth install + callback (user‑level tokens)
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

    console.log('OAuth response:', JSON.stringify(result, null, 2));

    // Check if we have a valid response
    if (!result.ok) {
      console.error('Slack OAuth error:', result.error);
      return res.status(400).send(`Authentication failed: ${result.error}`);
    }

    // Check for token in the response
    if (result.authed_user && result.authed_user.id) {
      // Prefer user token if available (from user_scopes), otherwise use the bot token
      const tokenToStore = (result.authed_user.access_token) ? 
                          result.authed_user.access_token : 
                          result.access_token;
      
      if (tokenToStore) {
        console.log(`Saving token for user ${result.authed_user.id} (${result.authed_user.access_token ? 'user token' : 'bot token'})`);
        await saveUserToken(result.authed_user.id, tokenToStore);
        return res.send('Authentication successful! You can now close this window.');
      }
    }
    
    // If we got here, something is wrong with the response format
    console.error('Invalid OAuth response:', result);
    return res.status(400).send('Authentication failed: Invalid response format');
  } catch (error) {
    console.error('OAuth error details:', error);
    res.status(500).send(`Authentication error: ${error.message}`);
  }
});

// ──────────────────────────────────────────────────────────────
// 5. Slack Events endpoint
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
// 6. Reaction handler
// ──────────────────────────────────────────────────────────────
async function handleReactionAdded(event) {
  console.log('Processing reaction with details:', event);

  // Try with user token first, fall back to bot token if user token fails
  const userToken = getUserToken(event.user);
  
  // First attempt with user token
  if (userToken) {
    try {
      console.log(`First attempt: Using token for user ${event.user} to access message history`);
      const userClient = new WebClient(userToken);
      
      const { messages } = await userClient.conversations.history({
        channel: event.item.channel,
        latest: event.item.ts,
        inclusive: true,
        limit: 1,
      });
      
      if (messages?.[0]) {
        return await processMessage(event, messages[0], userClient);
      } else {
        console.log('No message found using user token, trying bot token...');
      }
    } catch (error) {
      console.log(`Error using user token: ${error.message}, trying bot token...`);
    }
  } else {
    console.log('No user token found, using bot token...');
  }
  
  // Second attempt with bot token
  try {
    console.log('Second attempt: Using bot token to access message history');
    const botClient = new WebClient(process.env.SLACK_BOT_TOKEN);
    
    const { messages } = await botClient.conversations.history({
      channel: event.item.channel,
      latest: event.item.ts,
      inclusive: true,
      limit: 1,
    });
    
    if (messages?.[0]) {
      return await processMessage(event, messages[0], botClient);
    } else {
      console.log('No message found using bot token either, giving up');
      return;
    }
  } catch (error) {
    console.error('Error using bot token:', error);
    throw error;
  }
}

// Helper function to process a message and create a Notion task
async function processMessage(event, message, client) {
  const { user } = await client.users.info({ user: message.user });

  const parsedDue = parseDueDate(message.text);
  const defaultDue = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    .toISOString()
    .split('T')[0];

  const task = {
    name: `Task from Slack: ${message.text.slice(0, 50)}${message.text.length > 50 ? '…' : ''}`,
    description: `Original message: ${message.text}\n\nChannel: ${event.item.channel}\nTimestamp: ${event.item.ts}`,
    assignee: user.real_name || user.name,
    dueDate: parsedDue || defaultDue,
    priority: 'Medium',
    status: 'Not Started',
  };

  console.log('Creating Notion task:', task);
  return await createNotionTask(task);
}

// ──────────────────────────────────────────────────────────────
// 7. Root health‑check & server start
// ──────────────────────────────────────────────────────────────
app.get('/', (_req, res) => res.send('Slack‑Notion Integration Bot is running!'));

app.listen(port, () => console.log(`Server listening on port ${port}`));
