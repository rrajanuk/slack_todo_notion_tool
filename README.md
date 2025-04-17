# Slack-Notion Integration Bot

This bot integrates Slack reactions with Notion, allowing you to create tasks in Notion based on Slack reactions. Tasks are organized by person in a hierarchical structure.

## Features

- Create tasks in Notion from Slack messages using reactions
- Organize tasks by person in a hierarchical database structure
- Each person gets their own task database
- Parse due dates from message text
- Support for task properties: Name, Description, Due Date, Priority, and Status
- Multi-user support for accessing private channels and DMs

## Setup

1. Clone this repository
2. Install dependencies:
   ```bash
   npm install
   ```
3. Create a `.env` file with the following variables:
   ```
   SLACK_BOT_TOKEN=your-slack-bot-token
   SLACK_SIGNING_SECRET=your-slack-signing-secret
   SLACK_CLIENT_ID=your-slack-client-id
   SLACK_CLIENT_SECRET=your-slack-client-secret
   APP_URL=your-app-url (e.g., https://your-app.herokuapp.com)
   NOTION_API_KEY=your-notion-api-key
   ```
4. Run the setup script to create the Notion Task Hub database:
   ```bash
   npm run setup
   ```
   This will create a new database in your Notion workspace and provide you with a database ID to add to your `.env` file.

5. Add the Notion database ID to your `.env` file:
   ```
   NOTION_DATABASE_ID=your-notion-database-id
   ```

6. Start the server:
   ```bash
   npm start
   ```

## Configure Slack App

1. Create a new Slack app at [api.slack.com/apps](https://api.slack.com/apps)
2. Enable the Event Subscriptions feature
3. Subscribe to the `reaction_added` event
   - Make sure to toggle "Subscribe to events on behalf of users" option
4. Add the following OAuth scopes:
   - `reactions:read`
   - `channels:history`
   - `groups:history`
   - `im:history`
   - `mpim:history`
   - `users:read`
5. Configure OAuth:
   - Set the Redirect URL to `https://your-app-url/slack/oauth_redirect`
6. Set the request URL to your server's endpoint: `https://your-app-url/slack/events`
7. Generate and install the Bot User OAuth Token
8. Add all required tokens and secrets to your `.env` file

## User Installation

For accessing private channels and DMs, each user must authorize the app:

1. Users should visit `https://your-app-url/slack/install`
2. They will be redirected to Slack to authorize the app
3. After authorization, their tokens will be stored and used when they add reactions

## How It Works

1. When a user adds a reaction to a message in Slack, the bot receives a notification
2. The bot checks if the reacting user has previously authorized the app
   - If so, it uses their token to access the message (works in private channels/DMs)
   - If not, it falls back to the bot token (only works in public channels)
3. The bot retrieves the message text and user information
4. The bot checks if the person already has an entry in the Notion Task Hub
5. If not, it creates a new entry with the person's name and a task database
6. The bot adds the task to the person's task database with details from the message
7. Due dates are parsed from the message text if available

## Notion Database Structure

The bot creates a hierarchical database structure in Notion:

- **Notion Task Hub**: The main database with entries for each person
  - **Person Entry**: An entry for each person with name and status
    - **Tasks Database**: A database for each person containing their tasks
      - **Task**: Individual tasks with name, description, due date, priority, and status

## Task Properties

Tasks created in Notion have the following properties:

- **Task Name**: Title derived from the Slack message
- **Description**: Full message text with channel and timestamp information
- **Due Date**: Parsed from message text or defaulted to 7 days from creation
- **Priority**: Set to "Medium" by default
- **Status**: Set to "Not Started" by default

## License

ISC 