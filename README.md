# Slack-Notion Integration Bot

This bot integrates Slack reactions with Notion, allowing you to create tasks in Notion based on Slack reactions. Tasks are organized by person in a hierarchical structure.

## Features

- Create tasks in Notion from Slack messages using reactions
- Organize tasks by person in a hierarchical database structure
- Each person gets their own task database
- Parse due dates from message text
- Support for task properties: Name, Description, Due Date, Priority, and Status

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
4. Set the request URL to your server's endpoint: `https://your-domain.com/slack/events`
5. Generate and install the Bot User OAuth Token
6. Add the Bot Token and Signing Secret to your `.env` file

## How It Works

1. When a user adds a reaction to a message in Slack, the bot receives a notification
2. The bot retrieves the message text and user information
3. The bot checks if the person already has an entry in the Notion Task Hub
4. If not, it creates a new entry with the person's name and a task database
5. The bot adds the task to the person's task database with details from the message
6. Due dates are parsed from the message text if available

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