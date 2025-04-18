require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const crypto = require('crypto');
const axios = require('axios');
const { WebClient } = require('@slack/web-api');
const { createNotionTask } = require('./notion');
const { parseDueDate } = require('./dateParser');
const { saveUserToken, getUserToken } = require('./tokenStore');

const app = express();
const port = process.env.PORT || 3000;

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
    scope:
      'channels:history,groups:history,im:history,mpim:history,reactions:read,users:read',
    redirect_uri: redirectURI,
    state: crypto.randomBytes(8).toString('hex'),
  });
  res.redirect(`https://slack.com/oauth/v2/authorize?${params.toString()}`);
});

app.get('/slack/oauth_redirect', async (req, res) => {
  const { code } = req.query;
  
  try {
    // Use this exact redirect URI - don't rely on a variable
    const redirectURI = "https://fathomless-falls-52774-b4a9a959700b.herokuapp.com/slack/oauth_redirect";
    
    // Option 1: Using the slack SDK (recommended)
    const result = await botClient.oauth.v2.access({
      client_id: process.env.SLACK_CLIENT_ID,
      client_secret: process.env.SLACK_CLIENT_SECRET,
      code,
      redirect_uri: redirectURI
    });

    // OR Option 2: Using axios (if that's what you prefer)
    /*
    const result = await axios.post('https://slack.com/api/oauth.v2.access', null, {
      params: {
        code,
        client_id: process.env.SLACK_CLIENT_ID,
        client_secret: process.env.SLACK_CLIENT_SECRET,
        redirect_uri: redirectURI
      },
    });
    const data = result.data;
    */

    if (result.authed_user && result.authed_user.id && result.authed_user.access_token) {
      saveUserToken(result.authed_user.id, result.authed_user.access_token);
      res.send('Authentication successful! You can now close this window.');
    } else {
      console.error('OAuth error:', result);
      res.status(400).send('Authentication failed. Missing user information.');
    }
  } catch (error) {
    console.error('OAuth error:', error);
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

  if (type === 'event_callback' && event?.type === 'reaction_added') {
    handleReactionAdded(event).catch(console.error);
  }

  res.sendStatus(200);
});

// ──────────────────────────────────────────────────────────────
// 6. Reaction handler
// ──────────────────────────────────────────────────────────────
async function handleReactionAdded(event) {
  console.log('Reaction added:', event);

  // Prefer the reacting user's token for private data; fallback to bot
  const userToken = getUserToken(event.user);
  const client = new WebClient(userToken || process.env.SLACK_BOT_TOKEN);

  const { messages } = await client.conversations.history({
    channel: event.item.channel,
    latest: event.item.ts,
    inclusive: true,
    limit: 1,
  });
  const message = messages?.[0];
  if (!message) return console.log('No message found');

  const { user } = await client.users.info({ user: message.user });

  const parsedDue = parseDueDate(message.text);
  const defaultDue = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    .toISOString()
    .split('T')[0];

  const task = {
    name: `Task from Slack: ${message.text.slice(0, 50)}…`,
    description: `Original message: ${message.text}\n\nChannel: ${event.item.channel}\nTimestamp: ${event.item.ts}`,
    assignee: user.real_name || user.name,
    dueDate: parsedDue || defaultDue,
    priority: 'Medium',
    status: 'Not Started',
  };

  console.log('Creating Notion task:', task);
  await createNotionTask(task);
}

// ──────────────────────────────────────────────────────────────
// 7. Root health‑check & server start
// ──────────────────────────────────────────────────────────────
app.get('/', (_req, res) => res.send('Slack‑Notion Integration Bot is running!'));

app.listen(port, () => console.log(`Server listening on port ${port}`));
