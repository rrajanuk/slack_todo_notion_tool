require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const { WebClient } = require('@slack/web-api');
const { createNotionTask } = require('./notion');
const { parseDueDate } = require('./dateParser');

const app = express();
const port = process.env.PORT || 3000;

// Initialize Slack client
const slack = new WebClient(process.env.SLACK_BOT_TOKEN);

// Middleware
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// Verify Slack request signature
const verifySlackRequest = (req, res, next) => {
  // TODO: Implement Slack request verification
  next();
};

// Handle Slack event subscription challenge
app.post('/slack/events', verifySlackRequest, (req, res) => {
  const { type, challenge } = req.body;

  if (type === 'url_verification') {
    return res.json({ challenge });
  }

  // Handle other event types
  if (type === 'event_callback') {
    const { event } = req.body;
    
    // Handle reaction_added event
    if (event.type === 'reaction_added') {
      handleReactionAdded(event);
    }
  }

  // Always respond with 200 OK to acknowledge receipt
  res.sendStatus(200);
});

// Handle reaction_added event
async function handleReactionAdded(event) {
  try {
    console.log('Reaction added:', event);
    
    // Get message details
    const messageResponse = await slack.conversations.history({
      channel: event.item.channel,
      latest: event.item.ts,
      limit: 1,
      inclusive: true
    });

    const message = messageResponse.messages[0];
    if (!message) {
      console.log('No message found for the reaction');
      return;
    }

    // Get user info for the message author
    const userResponse = await slack.users.info({
      user: message.user
    });

    // Parse due date from message text
    const parsedDueDate = parseDueDate(message.text);
    const defaultDueDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

    // Create task object
    const task = {
      name: `Task from Slack: ${message.text.substring(0, 50)}...`,
      description: `Original message: ${message.text}\n\nChannel: ${event.item.channel}\nTimestamp: ${event.item.ts}`,
      assignee: userResponse.user.real_name || userResponse.user.name,
      dueDate: parsedDueDate || defaultDueDate,
      priority: 'Medium',
      status: 'Not Started'
    };

    console.log('Created task:', task);
    
    // Create task in Notion
    await createNotionTask(task);
  } catch (error) {
    console.error('Error handling reaction:', error);
  }
}

// Basic route for testing
app.get('/', (req, res) => {
  res.send('Slack-Notion Integration Bot is running!');
});

// Start the server
app.listen(port, () => {
  console.log(`Server is running on port ${port}`);
}); 