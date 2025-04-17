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
    // Query the main database to find an entry with the person's name
    const response = await notion.databases.query({
      database_id: process.env.NOTION_DATABASE_ID,
      filter: {
        property: 'Name',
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
    // Create a new page in the main database with the person's name
    const response = await notion.pages.create({
      parent: {
        database_id: process.env.NOTION_DATABASE_ID,
      },
      properties: {
        Name: {
          title: [
            {
              text: {
                content: personName,
              },
            },
          ],
        },
        Status: {
          select: {
            name: 'Active',
          },
        },
      },
      // Create a child database for tasks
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
        },
        {
          object: 'block',
          type: 'child_database',
          child_database: {
            title: `${personName}'s Tasks`,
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
          }
        }
      ],
    });

    // Find the child database ID
    const blocks = await notion.blocks.children.list({
      block_id: response.id,
    });

    const childDatabaseBlock = blocks.results.find(block => 
      block.type === 'child_database'
    );

    return {
      personPageId: response.id,
      tasksDatabaseId: childDatabaseBlock ? childDatabaseBlock.id : null
    };
  } catch (error) {
    console.error('Error creating person database:', error);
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
    const response = await notion.pages.create({
      parent: {
        database_id: tasksDatabaseId,
      },
      properties: {
        'Task Name': {
          title: [
            {
              text: {
                content: task.name,
              },
            },
          ],
        },
        'Description': {
          rich_text: [
            {
              text: {
                content: task.description,
              },
            },
          ],
        },
        'Due Date': {
          date: {
            start: task.dueDate,
          },
        },
        'Priority': {
          select: {
            name: task.priority,
          },
        },
        'Status': {
          select: {
            name: task.status || 'Not Started',
          },
        },
      },
    });

    console.log('Task created in person database:', response);
    return response;
  } catch (error) {
    console.error('Error creating task in person database:', error);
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
    // First try to find the person's database
    const personName = task.assignee;
    const existingEntry = await findPersonDatabase(personName);
    
    if (existingEntry) {
      // Get the tasks database ID from the existing entry
      const blocks = await notion.blocks.children.list({
        block_id: existingEntry.id,
      });

      const childDatabaseBlock = blocks.results.find(block => 
        block.type === 'child_database'
      );

      if (childDatabaseBlock) {
        // Add the task to the person's database
        return await addTaskToPersonDatabase(childDatabaseBlock.id, task);
      }
    }
    
    // If no existing entry or no child database, create a new one
    const { personPageId, tasksDatabaseId } = await createPersonDatabase(personName);
    
    if (tasksDatabaseId) {
      return await addTaskToPersonDatabase(tasksDatabaseId, task);
    } else {
      throw new Error('Failed to create task database for ' + personName);
    }
  } catch (error) {
    console.error('Error creating Notion task:', error);
    throw error;
  }
}

module.exports = {
  createNotionTask,
  findPersonDatabase,
  createPersonDatabase,
  addTaskToPersonDatabase
}; 