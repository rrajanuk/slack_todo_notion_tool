require('dotenv').config();
const { WebClient } = require('@slack/web-api');

// Initialize the Slack Web Client with the bot token
const botClient = new WebClient(process.env.SLACK_BOT_TOKEN);

/**
 * Reads recent messages from a Slack channel
 * @param {string} channelId - The Slack channel ID to read messages from
 * @param {number} limit - Maximum number of messages to retrieve (default: 10)
 */
async function readChannelMessages(channelId, limit = 10) {
  try {
    console.log(`Reading messages from channel: ${channelId}`);
    
    // Check if channel exists and bot has access
    try {
      const channelInfo = await botClient.conversations.info({
        channel: channelId
      });
      console.log(`Channel name: ${channelInfo.channel.name}`);
    } catch (error) {
      console.error(`Error accessing channel: ${error.message}`);
      if (error.data && error.data.error === 'channel_not_found') {
        console.error('Channel not found or bot does not have access to this channel');
      }
      return;
    }
    
    // Get messages from the channel
    const result = await botClient.conversations.history({
      channel: channelId,
      limit: limit
    });
    
    if (!result.ok) {
      console.error(`Error retrieving messages: ${result.error}`);
      return;
    }
    
    if (result.messages.length === 0) {
      console.log('No messages found in this channel');
      return;
    }
    
    // Print the messages
    console.log(`\nFound ${result.messages.length} messages:`);
    console.log('-----------------------------------');
    
    result.messages.forEach((message, index) => {
      const timestamp = new Date(parseInt(message.ts.split('.')[0]) * 1000);
      console.log(`\n[${index + 1}] Message at ${timestamp.toLocaleString()}:`);
      
      // Print user info if available
      if (message.user) {
        console.log(`From user: ${message.user}`);
      } else if (message.bot_id) {
        console.log(`From bot: ${message.bot_id}`);
      }
      
      // Print message text
      console.log(`Text: ${message.text}`);
      
      // Print reactions if any
      if (message.reactions && message.reactions.length > 0) {
        console.log('Reactions:');
        message.reactions.forEach(reaction => {
          console.log(`  :${reaction.name}: (${reaction.count})`);
        });
      }
    });
    
    console.log('-----------------------------------');
    
  } catch (error) {
    console.error(`Error: ${error.message}`);
    if (error.data) {
      console.error('API Error Details:', error.data);
    }
  }
}

// Check if this script is being run directly
if (require.main === module) {
  // Get channel ID from command line arguments
  const channelId = process.argv[2];
  const limit = parseInt(process.argv[3]) || 10;
  
  if (!channelId) {
    console.error('Please provide a channel ID as an argument');
    console.error('Usage: node readChannelMessages.js <channelId> [limit]');
    console.error('Example: node readChannelMessages.js C01234ABCDE 5');
    process.exit(1);
  }
  
  // Call the function with provided arguments
  readChannelMessages(channelId, limit)
    .catch(error => {
      console.error('Unhandled error:', error);
      process.exit(1);
    });
} else {
  // Export for use in other files
  module.exports = { readChannelMessages };
}
