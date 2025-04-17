require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const crypto = require('crypto');
const { WebClient } = require('@slack/web-api');
const { createNotionTask } = require('./notion');
const { parseDueDate } = require('./dateParser');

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
// 4. Slack Events endpoint
// ──────────────────────────────────────────────────────────────
// 4a. Friendly GET for manual pings / browser checks
app.get('/slack/events', (_req, res) => {
  res
    .status(200)
    .send('Slack events endpoint is alive – send a POST with the JSON payload.');
});

// 4b. Real Slack POST handler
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

  // Ack within 3 s
  res.sendStatus(200);
});

// ──────────────────────────────────────────────────────────────
// 5. Reaction handler
// ──────────────────────────────────────────────────────────────
async function handleReactionAdded(event) {
  console.log('Reaction added:', event);

  const { messages } = await slack.conversations.history({
    channel: event.item.channel,
    latest: event.item.ts,
    inclusive: true,
    limit: 1,
  });
  const message = messages?.[0];
  if (!message) return console.log('No message found');

  const { user } = await slack.users.info({ user: message.user });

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
// 6. Root health‑check & server start
// ──────────────────────────────────────────────────────────────
app.get('/', (_req, res) => res.send('Slack‑Notion Integration Bot is running!'));

app.listen(port, () => console.log(`Server listening on port ${port}`));
