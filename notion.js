require('dotenv').config();
const { Client } = require('@notionhq/client');

// Initialize Notion client
const notion = new Client({
  auth: process.env.NOTION_API_KEY,
});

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
    
    // Query using the correct title property name
    const response = await notion.databases.query({
      database_id: process.env.NOTION_DATABASE_ID,
      filter: {
        property: titleProperty,
        title: {
          equals: personName
        }
      }
    });

    if (response.results.length > 0) {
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
    
    // Add Status property if it exists in the database
    if (databaseInfo.properties['Status']) {
      properties['Status'] = {
        select: {
          name: 'Active',
        },
      };
    }
    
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
            content: task.name,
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
              content: task.description,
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
 * Creates a new task in the main Notion database
 * @param {Object} task - The task object containing task details
 * @returns {Promise<Object>} - The created Notion page
 */
async function createNotionTask(task) {
  try {
    // Make sure we have an assignee
    const personName = task.assignee || 'Unassigned';
    console.log(`Creating task for: ${personName}`);
    
    // First try to find the person's database
    let existingEntry = null;
    try {
      existingEntry = await findPersonDatabase(personName);
    } catch (error) {
      console.error('Error finding person database, will try to create new one:', error.message);
    }
    
    if (existingEntry) {
      console.log(`Found existing entry for ${personName}, ID: ${existingEntry.id}`);
      // Get the tasks database ID from the existing entry
      try {
        const blocks = await notion.blocks.children.list({
          block_id: existingEntry.id,
        });

        const childDatabaseBlock = blocks.results.find(block => 
          block.type === 'child_database'
        );

        if (childDatabaseBlock) {
          console.log(`Found child database for ${personName}, ID: ${childDatabaseBlock.id}`);
          // Add the task to the person's database
          return await addTaskToPersonDatabase(childDatabaseBlock.id, task);
        } else {
          console.log(`No child database found for ${personName}, creating new one`);
        }
      } catch (error) {
        console.error('Error getting child blocks, will create new database:', error.message);
      }
    }
    
    // If we get here, we need to create a new person entry and task database
    console.log(`Creating new database for ${personName}`);
    const { personPageId, tasksDatabaseId } = await createPersonDatabase(personName);
    
    if (tasksDatabaseId) {
      console.log(`Created new task database for ${personName}, ID: ${tasksDatabaseId}`);
      return await addTaskToPersonDatabase(tasksDatabaseId, task);
    } else {
      throw new Error('Failed to create task database for ' + personName);
    }
  } catch (error) {
    console.error('Error creating Notion task:', error);
    console.error('Error details:', error.message);
    throw error;
  }
}

module.exports = {
  createNotionTask,
  findPersonDatabase,
  createPersonDatabase,
  addTaskToPersonDatabase
}; 