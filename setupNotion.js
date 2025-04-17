require('dotenv').config();
const { Client } = require('@notionhq/client');

// Initialize Notion client
const notion = new Client({
  auth: process.env.NOTION_API_KEY,
});

/**
 * Check if the database exists
 * @param {string} databaseId - The database ID to check
 * @returns {Promise<boolean>} - Whether the database exists
 */
async function checkDatabaseExists(databaseId) {
  try {
    await notion.databases.retrieve({
      database_id: databaseId,
    });
    return true;
  } catch (error) {
    if (error.status === 404) {
      return false;
    }
    throw error;
  }
}

/**
 * Create the main Notion Task Hub database
 * @returns {Promise<string>} - The ID of the created database
 */
async function createMainDatabase() {
  try {
    console.log('Creating Notion Task Hub database...');
    
    // Create the database in the user's workspace
    const response = await notion.databases.create({
      parent: {
        type: 'workspace',
        workspace: true,
      },
      title: [
        {
          type: 'text',
          text: {
            content: 'Notion Task Hub',
          },
        },
      ],
      properties: {
        'Name': {
          title: {},
        },
        'Status': {
          select: {
            options: [
              {
                name: 'Active',
                color: 'green',
              },
              {
                name: 'Inactive',
                color: 'gray',
              },
            ],
          },
        },
        'Created Date': {
          date: {},
        },
      },
    });

    console.log('Notion Task Hub database created with ID:', response.id);
    console.log('Please update your .env file with this ID:', response.id);
    return response.id;
  } catch (error) {
    console.error('Error creating main database:', error);
    throw error;
  }
}

async function setupNotion() {
  try {
    // Check if database ID is provided in .env
    const databaseId = process.env.NOTION_DATABASE_ID;
    
    if (!databaseId) {
      console.log('No NOTION_DATABASE_ID found in .env file.');
      const newDatabaseId = await createMainDatabase();
      console.log(`\nPlease add the following line to your .env file:`);
      console.log(`NOTION_DATABASE_ID=${newDatabaseId}`);
      return;
    }
    
    // Check if provided database exists
    const exists = await checkDatabaseExists(databaseId);
    
    if (!exists) {
      console.log('Provided NOTION_DATABASE_ID does not exist or is not accessible.');
      const newDatabaseId = await createMainDatabase();
      console.log(`\nPlease update your .env file with the new database ID:`);
      console.log(`NOTION_DATABASE_ID=${newDatabaseId}`);
    } else {
      console.log('Notion Task Hub database exists and is accessible.');
    }
  } catch (error) {
    console.error('Error during setup:', error);
  }
}

// Run the setup process
setupNotion().then(() => {
  console.log('Setup complete.');
}).catch(error => {
  console.error('Setup failed:', error);
}); 