# 📋 Slack-Notion Task Integration Bot

A powerful Slack bot that automatically creates Notion tasks from Slack reactions. Transform any Slack message into an actionable task with just a click!

## ✨ Features

- **🎯 Reaction-Based Task Creation**: Create tasks in Notion by reacting to Slack messages
- **👥 Multi-User Support**: Full support for private channels, DMs, and group messages
- **📊 Organized Structure**: Hierarchical database system organizing tasks by person
- **📅 Smart Date Parsing**: Automatically extracts due dates from message content
- **⚙️ Rich Task Properties**: Includes name, description, due date, priority, and status
- **🔒 Secure OAuth Flow**: User-level authorization for accessing private conversations

## 🚀 Quick Start

### Prerequisites

- Node.js (v14 or higher)
- A Slack workspace where you can create apps
- A Notion account with API access

### Installation

1. **Clone the repository**
   ```bash
   git clone <your-repo-url>
   cd slack-todo-task
   ```

2. **Install dependencies**
   ```bash
   npm install
   ```

3. **Configure environment variables**
   
   Copy the example environment file:
   ```bash
   cp .env.example .env
   ```
   
   Edit `.env` and add your credentials (see [Configuration](#-configuration) below)

4. **Initialize Notion database**
   
   Run the setup script to create the Task Hub database:
   ```bash
   npm run setup
   ```
   
   Copy the database ID from the output and add it to your `.env` file.

5. **Start the application**
   ```bash
   npm start
   ```

## 🔧 Configuration

### Slack App Setup

1. **Create a Slack App**
   - Go to [api.slack.com/apps](https://api.slack.com/apps)
   - Click "Create New App" → "From scratch"
   - Name your app and select your workspace

2. **Configure OAuth & Permissions**
   
   Add the following **Bot Token Scopes**:
   - `reactions:read`
   - `channels:history`
   - `groups:history`
   - `im:history`
   - `mpim:history`
   - `users:read`
   - `chat:write`
   - `chat:write.public`
   
   Add the following **User Token Scopes**:
   - `channels:history`
   - `groups:history`
   - `im:history`
   - `mpim:history`
   - `reactions:read`
   - `users:read`

3. **Set OAuth Redirect URL**
   ```
   https://your-app-url/slack/oauth_redirect
   ```

4. **Enable Event Subscriptions**
   - Toggle "Enable Events" to ON
   - Set Request URL: `https://your-app-url/slack/events`
   - Subscribe to bot event: `reaction_added`
   - **Important**: Enable "Subscribe to events on behalf of users"

5. **Install to Workspace**
   - Click "Install to Workspace" and authorize
   - Copy the **Bot User OAuth Token** (starts with `xoxb-`)
   - Copy the **Signing Secret** from Basic Information

6. **Get App Credentials**
   - From "Basic Information", copy:
     - Client ID
     - Client Secret

### Notion Setup

1. **Get Notion API Key**
   - Go to [notion.so/my-integrations](https://www.notion.so/my-integrations)
   - Click "+ New integration"
   - Give it a name and select your workspace
   - Copy the **Internal Integration Token**

2. **Run Database Setup**
   ```bash
   npm run setup
   ```
   - This creates the Task Hub database in your Notion workspace
   - Copy the database ID from the console output

### Environment Variables

Update your `.env` file with all credentials:

```env
# Slack API Credentials
SLACK_BOT_TOKEN=xoxb-your-bot-token-here
SLACK_SIGNING_SECRET=your-signing-secret-here
SLACK_CLIENT_ID=your-client-id-here
SLACK_CLIENT_SECRET=your-client-secret-here

# Notion API
NOTION_API_KEY=secret_your-notion-api-key-here
NOTION_DATABASE_ID=your-notion-database-id-here

# Application URL
APP_URL=https://your-app.herokuapp.com

# Server Port (optional)
PORT=3000
```

**🔒 Security Note**: Never commit your `.env` file to version control. Use `.env.example` as a template.

## 📖 Usage

### For Users

1. **Authorize the App** (Required for private channels/DMs)
   
   Visit: `https://your-app-url/slack/install`
   
   Click "Allow" to authorize the bot to access your messages

2. **Create Tasks**
   
   Simply react to any Slack message with the configured emoji (e.g., `:wonder-woman:`)
   
   The bot will:
   - Create a task in your Notion Task Hub
   - Extract the message as the task description
   - Parse any dates mentioned in the message
   - Set default priority and status

### Message Date Parsing

The bot intelligently parses dates from messages:

- **Relative dates**: "tomorrow", "next week", "in 3 days"
- **Absolute dates**: "December 25", "12/25/2024", "Dec 25th"
- **Time specifications**: "at 3pm", "by 5:30 PM"

Example: "Submit the report by next Friday at 2pm" → Due date: Next Friday 2:00 PM

## 🗂️ Database Structure

The bot creates a hierarchical Notion database system:

```
📦 Notion Task Hub (Main Database)
├── 👤 Person Entry (e.g., "John Doe")
│   ├── Name: String
│   ├── Status: Select
│   └── 📊 Tasks Database
│       └── 📝 Task
│           ├── Task Name: Title
│           ├── Description: Text
│           ├── Due Date: Date
│           ├── Priority: Select (High/Medium/Low)
│           └── Status: Select (Not Started/In Progress/Completed)
```

## 🚢 Deployment

### Heroku Deployment

1. **Create a Heroku app**
   ```bash
   heroku create your-app-name
   ```

2. **Set environment variables**
   ```bash
   heroku config:set SLACK_BOT_TOKEN=your-token
   heroku config:set SLACK_SIGNING_SECRET=your-secret
   # ... set all other env vars
   ```

3. **Deploy**
   ```bash
   git push heroku main
   ```

4. **Update APP_URL**
   - Update your `.env` and Heroku config with your app URL
   - Update Slack app URLs (OAuth redirect, Event subscription)

## 🛠️ Development

### Project Structure

```
slack-todo-task/
├── app.js              # Main application logic
├── notion.js           # Notion API interactions
├── dateParser.js       # Date parsing utilities
├── db.js               # Database operations (PostgreSQL)
├── tokenStore.js       # User token management
├── setupNotion.js      # Database initialization script
├── package.json        # Dependencies
├── .env.example        # Environment template
└── README.md           # This file
```

### Available Scripts

- `npm start` - Start the application
- `npm run setup` - Initialize Notion database
- `npm test` - Run tests (coming soon)

## 🔍 Troubleshooting

### Bot not responding to reactions

- Verify Event Subscriptions are enabled
- Check that `reaction_added` event is subscribed
- Ensure your app URL is accessible and correct
- Check server logs for errors

### Private channel/DM access issues

- User must authorize via `/slack/install` endpoint
- Verify user token scopes include channel access permissions
- Check that "Subscribe to events on behalf of users" is enabled

### Notion database not created

- Verify your Notion API key is correct
- Ensure the integration has access to your workspace
- Check that you've shared the database with your integration

## 📄 License

ISC

## 🤝 Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

---

**Made with ❤️ for productivity enthusiasts** 