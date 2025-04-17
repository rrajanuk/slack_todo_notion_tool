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

// Order matters: json/urlencoded parsers *after* we attach the rawBodySaver
app.use(bodyParser.json({ verify: rawBodySaver }));
app.use(bodyParser.urlencoded({ extended: true, verify: rawBodySaver }));

// ──────────────────────────────────────────────────────────────
// 2. Slack & Notion clients
// ──────────────────────────────────────────────────────────────
const slack = new WebClient(process.env.SLACK_BOT_TOKEN);

// ──────────────────────────────────────────────────────────────
// 3. Verify Slack signing secret (disabled until URL is verified)
//    If you get 400s while verifying, comment this middleware
// ──────────────────────────────────────────────────────────────
function verifySlackRequest(req, res, next) {
  const ts  = req.headers['x-slack-request-timestamp'];
  const sig = req.headers['x-slack-signature'];

  // Skip verification for non‑Slack requests (health‑checks, etc.)
  if (!ts || !sig) return next();

  // Prevent replay attacks (> 5 min old)
  if (Math.abs(Date.now() / 1000 - ts) > 60 * 5) {
    return res.status(400).send('Stale request');
  }

  const hmac = crypto
    .createHmac('sha256', process.env.SLACK_SIGNING_SECRET)
    .update(`v0:${ts}:${req.rawBody}`);
  const mySig = `v0=${hmac.digest('hex')}`;

  try {
    if (crypto.timingSafeEqual(Buffer.from(mySig), Buffer.from(sig))) {
      return next();
    }
  } catch (_) {
    // timingSafeEqual throws if lengths differ
  }
  return res.status(400).send('Bad signature');
}

// ──────────────────────────────────────────────────────────────
// 4. Slack Events endpoint
// ──────────────────────────────────────────────────────────────
app.post('/slack/events', verifySlackRequest, async (req, res) => {
  const { type, challenge, event } = req.body;

  // 4a. URL‑verification handshake
  if (type === 'url_verification') {
    return res.status(200).json({ challenge });
  }

  // 4b. reaction_added → Notion task (fire‑and‑forget)
  if (type === 'event_callback' && event?.type === 'reaction_added') {
    handleReactionAdded(event).catch(console.error);
  }

  // Acknowledge every call within 3 seconds
  return res.sendStatus(200);
});

// ──────────────────────────────────────────────────────────────
// 5. Reaction handler
// ──────────────────────────────────────────────────────────────
async function handleReactionAdded(event) {
  console.log('Reaction added:', event);

  // Fetch original message
  const { messages } = await slack.conversations.history({
    channel: event.item.channel,
    latest: event.item.ts,
    inclusive: true,
    limit: 1,
  });
  const message = messages?.[0];
  if (!message) return console.log('No message found');

  // Fetch author details
  const { user } = await slack.users.info({ user: message.user });

  // Prepare task object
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
// 6. Health‑check route & server start
// ──────────────────────────────────────────────────────────────
app.get('/', (_req, res) => res.send('Slack‑Notion Integration Bot is running!'));

app.listen(port, () => console.log(`Server listening on port ${port}`));
