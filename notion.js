require('dotenv').config();
const { Client } = require('@notionhq/client');
const { getUserNotionIds, saveUserNotionIds } = require('./db');

// Initialize Notion client
const notion = new Client({
  auth: process.env.NOTION_API_KEY,
});

// Helper function to safely truncate text for Notion
function truncateForNotion(text, maxLength = 2000) {
  if (!text) return '';
  
  // If text is already under the limit, return it as is
  if (text.length <= maxLength) return text;
  
  // Otherwise truncate and add indicator
  const truncated = text.substring(0, maxLength - 3) + '...';
  console.log(`[NOTION] Truncated text from ${text.length} to ${truncated.length} characters`);
  return truncated;
}

/**
 * Find a database for a specific person
 * @param {string} personName - The name of the person
 * @returns {Promise<Object|null>} - The database information or null if not found
 */
async function findPersonDatabase(personName) {
  try {
    // First, get the database schema to check the actual property name for 'Name'
    const databaseInfo = await notion.databases.retrieve({
      database_id: process.env.NOTION_DATABASE_ID,
    });
    
    console.log('Database properties:', Object.keys(databaseInfo.properties));
    
    // Find the title property (which is typically named 'Name' but could be something else)
    const titleProperty = Object.keys(databaseInfo.properties).find(key => 
      databaseInfo.properties[key].type === 'title'
    );
    
    if (!titleProperty) {
      console.error('Could not find the title property in the database');
      throw new Error('Database schema error: No title property found');
    }
    
    console.log(`Using title property: "${titleProperty}" instead of "Name"`);
    
    // Try exact match first
    let response = await notion.databases.query({
      database_id: process.env.NOTION_DATABASE_ID,
      filter: {
        property: titleProperty,
        title: {
          equals: personName
        }
      }
    });

    if (response.results.length > 0) {
      console.log(`Found exact match for "${personName}"`);
      return response.results[0];
    }
    
    // If exact match fails, try contains match (case insensitive)
    console.log(`No exact match found, trying contains match for "${personName}"`);
    response = await notion.databases.query({
      database_id: process.env.NOTION_DATABASE_ID,
      filter: {
        property: titleProperty,
        title: {
          contains: personName
        }
      }
    });
    
    if (response.results.length > 0) {
      console.log(`Found contains match for "${personName}": "${response.results[0].properties[titleProperty]?.title[0]?.plain_text}"`);
      return response.results[0];
    }
    
    return null;
  } catch (error) {
    console.error('Error finding person database:', error);
    console.error('Error details:', error.message);
    if (error.code === 'validation_error') {
      console.error('This is likely due to a mismatch between property names in your code and the actual Notion database schema.');
    }
    throw error;
  }
}

/**
 * Create a new database entry for a person
 * @param {string} personName - The name of the person
 * @returns {Promise<string>} - The ID of the newly created database
 */
async function createPersonDatabase(personName) {
  try {
    // Get the database schema to find the title property
    const databaseInfo = await notion.databases.retrieve({
      database_id: process.env.NOTION_DATABASE_ID,
    });
    
    // Find the title property name
    const titleProperty = Object.keys(databaseInfo.properties).find(key => 
      databaseInfo.properties[key].type === 'title'
    );
    
    if (!titleProperty) {
      throw new Error('Database schema error: No title property found');
    }
    
    // Create properties object with the correct title property name
    const properties = {};
    properties[titleProperty] = {
      title: [
        {
          text: {
            content: personName,
          },
        },
      ],
    };
    
    // Don't set Status property as it seems to be a 'status' type and not a 'select' type
    // Let Notion handle the default value instead
    
    // Step 1: Create a simple page first without any children blocks
    console.log(`Creating a page for ${personName}`);
    const response = await notion.pages.create({
      parent: {
        database_id: process.env.NOTION_DATABASE_ID,
      },
      properties: properties
    });
    
    console.log(`Created page for ${personName}, ID: ${response.id}`);
    
    // Step 2: Add a heading block
    console.log(`Adding a heading block`);
    await notion.blocks.children.append({
      block_id: response.id,
      children: [
        {
          object: 'block',
          type: 'heading_2',
          heading_2: {
            rich_text: [
              {
                type: 'text',
                text: {
                  content: 'Tasks',
                }
              }
            ]
          }
        }
      ]
    });
    
    // Step 3: Create a database separately
    console.log(`Creating a database for ${personName}`);
    const databaseResponse = await notion.databases.create({
      parent: {
        type: "page_id",
        page_id: response.id
      },
      title: [
        {
          type: "text",
          text: {
            content: `${personName}'s Tasks`
          }
        }
      ],
      properties: {
        'Task Name': {
          title: {}
        },
        'Description': {
          rich_text: {}
        },
        'Due Date': {
          date: {}
        },
        'Priority': {
          select: {
            options: [
              {
                name: 'High',
                color: 'red'
              },
              {
                name: 'Medium',
                color: 'yellow'
              },
              {
                name: 'Low',
                color: 'blue'
              }
            ]
          }
        },
        'Status': {
          select: {
            options: [
              {
                name: 'Not Started',
                color: 'gray'
              },
              {
                name: 'In Progress',
                color: 'yellow'
              },
              {
                name: 'Completed',
                color: 'green'
              }
            ]
          }
        }
      }
    });
    
    console.log(`Created database for ${personName}, ID: ${databaseResponse.id}`);

    return {
      personPageId: response.id,
      tasksDatabaseId: databaseResponse.id
    };
  } catch (error) {
    console.error('Error creating person database:', error);
    console.error('Error details:', error.message);
    throw error;
  }
}

/**
 * Add a task to a person's task database
 * @param {string} tasksDatabaseId - The ID of the tasks database
 * @param {Object} task - The task object containing task details
 * @returns {Promise<Object>} - The created Notion page for the task
 */
async function addTaskToPersonDatabase(tasksDatabaseId, task) {
  try {
    // First, get the database schema to check the actual property names
    const databaseInfo = await notion.databases.retrieve({
      database_id: tasksDatabaseId,
    });
    
    console.log('Task database properties:', Object.keys(databaseInfo.properties));
    
    // Find the title property (should be 'Task Name')
    const titleProperty = Object.keys(databaseInfo.properties).find(key => 
      databaseInfo.properties[key].type === 'title'
    );
    
    if (!titleProperty) {
      throw new Error('Task database schema error: No title property found');
    }
    
    // Create properties object using the correct property names
    const properties = {};
    properties[titleProperty] = {
      title: [
        {
          text: {
            content: truncateForNotion(task.name, 2000),
          },
        },
      ],
    };
    
    // Add other properties if they exist
    if (databaseInfo.properties['Description']) {
      properties['Description'] = {
        rich_text: [
          {
            text: {
              content: truncateForNotion(task.description, 2000),
            },
          },
        ],
      };
    }
    
    if (databaseInfo.properties['Due Date']) {
      properties['Due Date'] = {
        date: {
          start: task.dueDate,
        },
      };
    }
    
    if (databaseInfo.properties['Priority']) {
      properties['Priority'] = {
        select: {
          name: task.priority,
        },
      };
    }
    
    if (databaseInfo.properties['Status']) {
      properties['Status'] = {
        select: {
          name: task.status || 'Not Started',
        },
      };
    }
    
    const response = await notion.pages.create({
      parent: {
        database_id: tasksDatabaseId,
      },
      properties: properties,
    });

    console.log('Task created in person database:', response.id);
    return response;
  } catch (error) {
    console.error('Error creating task in person database:', error);
    console.error('Error details:', error.message);
    throw error;
  }
}

/**
 * Create a Notion task for a specific person
 * @param {string} personName - The name of the person to assign the task to
 * @param {Object} task - The task object containing task details
 * @param {string} userId - The Slack user ID (optional - for storing in db)
 * @returns {Promise<Object>} - The created task page
 */
async function createNotionTask(personName, task, userId) {
  try {
    console.log(`Creating task for person: ${personName}`);
    
    // Step 1: Check if we have the database ID already saved in our database (if userId provided)
    let tasksDatabaseId = null;
    if (userId && db.isConnected()) {
      try {
        const userData = await db.getUserTokens(userId);
        if (userData && userData.notion_task_db_id) {
          console.log(`Found existing task database ID for user ${userId} in our db: ${userData.notion_task_db_id}`);
          tasksDatabaseId = userData.notion_task_db_id;
          
          // Verify this database ID is still valid by trying to retrieve it
          try {
            const dbInfo = await notion.databases.retrieve({
              database_id: tasksDatabaseId
            });
            console.log(`Verified existing database ID is valid for user ${userId}`);
          } catch (verifyError) {
            console.warn(`Database ID in our records is no longer valid for user ${userId}, will search again`, verifyError.message);
            tasksDatabaseId = null;
          }
        }
      } catch (dbError) {
        console.error('Error retrieving user tokens:', dbError);
      }
    }
    
    // Step 2: If no database ID from our db, try to find the person's database in Notion
    let personDatabase = null;
    if (!tasksDatabaseId) {
      personDatabase = await findPersonDatabase(personName);
      
      if (personDatabase) {
        console.log(`Found person database for ${personName}`);
        
        // Try to find the Tasks database inside this page
        const tasksDatabase = await findChildTasksDatabase(personDatabase.id);
        
        if (tasksDatabase) {
          console.log(`Found tasks database for ${personName}`);
          tasksDatabaseId = tasksDatabase.id;
          
          // Save the database ID for future use
          if (userId && db.isConnected()) {
            try {
              await db.saveNotionTaskDatabaseId(userId, tasksDatabaseId, personDatabase.id);
              console.log(`Saved task database ID for user ${userId} in our db: ${tasksDatabaseId}`);
            } catch (dbError) {
              console.error('Error saving task database ID:', dbError);
            }
          }
        }
      }
    }
    
    // Step 3: If still no tasks database, create a new one
    if (!tasksDatabaseId) {
      // Perform one more thorough search with different matching criteria
      // Sometimes the name might be slightly different or have extra spaces
      if (!personDatabase) {
        console.log(`No database found for ${personName}, trying fuzzy search...`);
        
        // Try a more flexible search approach
        try {
          const allDatabases = await notion.databases.query({
            database_id: process.env.NOTION_DATABASE_ID,
            page_size: 100
          });
          
          // Try to find by name similarity
          const titleProperty = Object.keys(allDatabases.results[0]?.properties || {}).find(
            key => allDatabases.results[0]?.properties[key]?.type === 'title'
          );
          
          if (titleProperty) {
            for (const result of allDatabases.results) {
              const titleObj = result.properties[titleProperty];
              if (titleObj?.type === 'title' && titleObj.title.length > 0) {
                const title = titleObj.title[0].plain_text;
                if (title && (
                    title.toLowerCase().includes(personName.toLowerCase()) || 
                    personName.toLowerCase().includes(title.toLowerCase())
                  )) {
                  console.log(`Found fuzzy match for "${personName}": "${title}"`);
                  personDatabase = result;
                  break;
                }
              }
            }
          }
        } catch (fuzzySearchError) {
          console.error('Error during fuzzy search:', fuzzySearchError.message);
        }
      }
      
      // If we found the person database through fuzzy search, check for tasks database
      if (personDatabase && !tasksDatabaseId) {
        try {
          const tasksDatabase = await findChildTasksDatabase(personDatabase.id);
          if (tasksDatabase) {
            console.log(`Found tasks database for ${personName} after fuzzy search`);
            tasksDatabaseId = tasksDatabase.id;
            
            // Save the database ID for future use
            if (userId && db.isConnected()) {
              try {
                await db.saveNotionTaskDatabaseId(userId, tasksDatabaseId, personDatabase.id);
                console.log(`Saved task database ID for user ${userId} in our db: ${tasksDatabaseId}`);
              } catch (dbError) {
                console.error('Error saving task database ID:', dbError);
              }
            }
          }
        } catch (error) {
          console.error('Error finding child tasks database after fuzzy search:', error.message);
        }
      }
      
      // If still no database found, create a new one
      if (!tasksDatabaseId) {
        console.log(`No tasks database found for ${personName}, creating new one`);
        personDatabase = await createPersonDatabase(personName);
        
        // Find the newly created tasks database within this page
        const tasksDatabase = await findChildTasksDatabase(personDatabase.id);
        if (!tasksDatabase) {
          throw new Error('Failed to find tasks database in newly created page');
        }
        
        tasksDatabaseId = tasksDatabase.id;
        
        // Save the database ID for future use
        if (userId && db.isConnected()) {
          try {
            await db.saveNotionTaskDatabaseId(userId, tasksDatabaseId, personDatabase.id);
            console.log(`Saved task database ID for user ${userId} in our db: ${tasksDatabaseId}`);
          } catch (dbError) {
            console.error('Error saving task database ID:', dbError);
          }
        }
      }
    }
    
    // Step 4: Add the task to the database
    return await addTaskToPersonDatabase(tasksDatabaseId, task);
  } catch (error) {
    console.error('Error creating Notion task:', error);
    throw error;
  }
}

/**
 * Find a tasks database that is a child of a page
 * @param {string} pageId - The ID of the parent page
 * @returns {Promise<Object|null>} - The tasks database or null if not found
 */
async function findChildTasksDatabase(pageId) {
  try {
    console.log(`Looking for tasks database in page ${pageId}`);
    
    const response = await notion.blocks.children.list({
      block_id: pageId,
      page_size: 100,
    });
    
    for (const block of response.results) {
      if (block.type === 'child_database') {
        console.log(`Found child database: ${block.id}`);
        
        // Verify this is a tasks database by checking its schema
        try {
          const dbInfo = await notion.databases.retrieve({
            database_id: block.id
          });
          
          // Check if this has typical task properties
          const properties = Object.keys(dbInfo.properties);
          if (properties.includes('Status') || 
              properties.includes('Task Name') || 
              properties.includes('Description')) {
            console.log(`Confirmed this is a tasks database: ${block.id}`);
            return block;
          }
        } catch (error) {
          console.warn(`Error verifying database ${block.id}:`, error.message);
        }
      }
    }
    
    console.log(`No tasks database found in page ${pageId}`);
    return null;
  } catch (error) {
    console.error(`Error finding tasks database in page ${pageId}:`, error);
    console.error('Error details:', error.message);
    return null;
  }
}

module.exports = {
  createNotionTask,
  findPersonDatabase,
  createPersonDatabase,
  addTaskToPersonDatabase
}; 