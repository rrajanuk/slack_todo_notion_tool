require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const crypto = require('crypto');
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
// 2. Slack & Notion clients
// ──────────────────────────────────────────────────────────────
const slack = new WebClient(process.env.SLACK_BOT_TOKEN);

// ──────────────────────────────────────────────────────────────
// 3. Verify Slack signing secret (disable during first URL‑verify)
// ──────────────────────────────────────────────────────────────
function verifySlackRequest(req, res, next) {
  const ts  = req.headers['x-slack-request-timestamp'];
  const sig = req.headers['x-slack-signature'];
  if (!ts || !sig) return next(); // Non‑Slack or testing requests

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
// 4. OAuth endpoints for multi-user support
// ──────────────────────────────────────────────────────────────
app.get('/slack/install', (req, res) => {
  const clientId = process.env.SLACK_CLIENT_ID;
  const scopes = 'reactions:read,channels:history,groups:history,im:history,mpim:history,users:read';
  const redirectUri = `${process.env.APP_URL}/slack/oauth_redirect`;
  
  const url = `https://slack.com/oauth/v2/authorize?client_id=${clientId}&scope=${scopes}&redirect_uri=${redirectUri}`;
  res.redirect(url);
});

app.get('/slack/oauth_redirect', async (req, res) => {
  const { code } = req.query;
  
  try {
    const result = await slack.oauth.v2.access({
      client_id: process.env.SLACK_CLIENT_ID,
      client_secret: process.env.SLACK_CLIENT_SECRET,
      code,
      redirect_uri: `${process.env.APP_URL}/slack/oauth_redirect`
    });

    if (result.authed_user && result.authed_user.id && result.authed_user.access_token) {
      saveUserToken(result.authed_user.id, result.authed_user.access_token);
      res.send('Authentication successful! You can now close this window.');
    } else {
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
// 5a. Friendly GET for manual pings / browser checks
app.get('/slack/events', (_req, res) => {
  res
    .status(200)
    .send('Slack events endpoint is alive – send a POST with the JSON payload.');
});

// 5b. Real Slack POST handler
app.post('/slack/events', verifySlackRequest, async (req, res) => {
  const { type, challenge, event } = req.body;

  // URL‑verification handshake
  if (type === 'url_verification') {
    return res.status(200).json({ challenge });
  }

  // reaction_added → Notion task
  if (type === 'event_callback' && event?.type === 'reaction_added') {
    handleReactionAdded(event).catch(console.error);
  }

  // Ack within 3 s
  res.sendStatus(200);
});

// ──────────────────────────────────────────────────────────────
// 6. Reaction handler
// ──────────────────────────────────────────────────────────────
async function handleReactionAdded(event) {
  console.log('Reaction added:', event);

  // Grab the *reacting* user's token (fallback to bot)
  const userToken = getUserToken(event.user);
  const client = new WebClient(userToken || process.env.SLACK_BOT_TOKEN);

  // Fetch the original message (works even in privates if user is a member)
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
