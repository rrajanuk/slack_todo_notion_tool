require('dotenv').config();
const express = require('express');
const { WebClient } = require('@slack/web-api');
const { Client } = require('@notionhq/client');

const app = express();
const port = process.env.PORT || 3000;

// Initialize Slack client
const slack = new WebClient(process.env.SLACK_BOT_TOKEN);

// Initialize Notion client
const notion = new Client({
  auth: process.env.NOTION_API_KEY,
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Basic route for testing
app.get('/', (req, res) => {
  res.send('Slack-Notion Integration Bot is running!');
});

app.listen(port, () => {
  console.log(`Server is running on port ${port}`);
}); 