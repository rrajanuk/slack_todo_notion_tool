const { Pool } = require('pg');

// Use Heroku's DATABASE_URL environment variable
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false // Required for Heroku Postgres
  }
});

// Initialize the database by creating tables if they don't exist
async function connectDB() {
  try {
    // Create the userTokens table if it doesn't exist
    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_tokens (
        user_id TEXT PRIMARY KEY,
        token TEXT NOT NULL,
        team_id TEXT,
        notion_task_db_id TEXT,
        notion_page_id TEXT,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    
    // Add new columns if they don't exist
    try {
      await pool.query(`
        ALTER TABLE user_tokens 
        ADD COLUMN IF NOT EXISTS notion_task_db_id TEXT,
        ADD COLUMN IF NOT EXISTS notion_page_id TEXT,
        ADD COLUMN IF NOT EXISTS team_id TEXT
      `);
    } catch (alterError) {
      console.error('Error altering table:', alterError);
    }
    
    console.log('Connected to Postgres database');
  } catch (error) {
    console.error('Postgres connection error:', error);
  }
}

async function saveUserToken(userId, token, teamId) {
  try {
    const query = `
      INSERT INTO user_tokens (user_id, token, team_id, updated_at)
      VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
      ON CONFLICT (user_id) 
      DO UPDATE SET token = $2, team_id = $3, updated_at = CURRENT_TIMESTAMP
    `;
    await pool.query(query, [userId, token, teamId]);
    console.log(`Saved token for user: ${userId} in workspace: ${teamId}`);
  } catch (error) {
    console.error('Error saving user token:', error);
  }
}

async function saveUserNotionIds(userId, taskDbId, pageId) {
  try {
    const query = `
      UPDATE user_tokens 
      SET notion_task_db_id = $2, 
          notion_page_id = $3
      WHERE user_id = $1
    `;
    await pool.query(query, [userId, taskDbId, pageId]);
    console.log(`Saved Notion IDs for user: ${userId}, Task DB ID: ${taskDbId}, Page ID: ${pageId}`);
  } catch (error) {
    console.error('Error saving user Notion IDs:', error);
  }
}

async function getUserNotionIds(userId) {
  if (!userId) {
    console.error('getUserNotionIds called with null or undefined userId');
    return null;
  }
  
  try {
    console.log(`Retrieving Notion IDs for user: ${userId}`);
    const result = await pool.query('SELECT notion_task_db_id, notion_page_id FROM user_tokens WHERE user_id = $1', [userId]);
    
    if (result.rows.length === 0) {
      console.log(`No Notion IDs found for user: ${userId}`);
      return null;
    }
    
    const { notion_task_db_id, notion_page_id } = result.rows[0];
    
    if (!notion_task_db_id || !notion_page_id) {
      console.log(`Incomplete Notion IDs for user: ${userId}`);
      return null;
    }
    
    console.log(`Successfully retrieved Notion IDs for user: ${userId}`);
    return { taskDbId: notion_task_db_id, pageId: notion_page_id };
  } catch (error) {
    console.error(`Database error while getting Notion IDs for user ${userId}:`, error);
    return null;
  }
}

async function getUserToken(userId) {
  if (!userId) {
    console.error('getUserToken called with null or undefined userId');
    return null;
  }
  
  try {
    console.log(`Retrieving token for user: ${userId}`);
    const result = await pool.query('SELECT token, updated_at FROM user_tokens WHERE user_id = $1', [userId]);
    
    if (result.rows.length === 0) {
      console.log(`No token found for user: ${userId}`);
      return null;
    }
    
    const { token, updated_at } = result.rows[0];
    
    // Log when the token was last updated
    const lastUpdated = new Date(updated_at);
    const ageInDays = (Date.now() - lastUpdated.getTime()) / (1000 * 60 * 60 * 24);
    console.log(`Token for user ${userId} was last updated ${ageInDays.toFixed(1)} days ago`);
    
    // Check if token looks valid (basic check)
    if (!token || typeof token !== 'string' || token.trim() === '') {
      console.error(`Invalid token format for user: ${userId}`);
      return null;
    }
    
    console.log(`Successfully retrieved token for user: ${userId}`);
    return token;
  } catch (error) {
    console.error(`Database error while getting token for user ${userId}:`, error);
    return null;
  }
}

async function userExists(userId) {
  if (!userId) {
    console.error('userExists called with null or undefined userId');
    return false;
  }
  
  try {
    console.log(`Checking existence for user: ${userId}`);
    const result = await pool.query('SELECT 1 FROM user_tokens WHERE user_id = $1', [userId]);
    
    if (result.rows.length > 0) {
      console.log(`User ${userId} exists in the database.`);
      return true;
    } else {
      console.log(`User ${userId} does not exist in the database.`);
      return false;
    }
  } catch (error) {
    console.error(`Database error while checking user existence for user ${userId}:`, error);
    return false;
  }
}

// Add a getUserTokens function
async function getUserTokens(userId) {
  if (!userId) {
    console.error('getUserTokens called with null or undefined userId');
    return null;
  }
  
  try {
    console.log(`Retrieving token data for user: ${userId}`);
    const result = await pool.query('SELECT token, notion_task_db_id, notion_page_id, updated_at FROM user_tokens WHERE user_id = $1', [userId]);
    
    if (result.rows.length === 0) {
      console.log(`No token data found for user: ${userId}`);
      return null;
    }
    
    console.log(`Successfully retrieved token data for user: ${userId}`);
    return result.rows[0];
  } catch (error) {
    console.error(`Database error while getting token data for user ${userId}:`, error);
    return null;
  }
}

// Add a saveNotionTaskDatabaseId function
async function saveNotionTaskDatabaseId(userId, taskDbId, pageId) {
  if (!userId || !taskDbId) {
    console.error(`Missing required parameters: userId=${userId}, taskDbId=${taskDbId}`);
    return false;
  }
  
  try {
    // Check if user exists
    const userCheck = await pool.query('SELECT 1 FROM user_tokens WHERE user_id = $1', [userId]);
    
    if (userCheck.rows.length === 0) {
      // User doesn't exist, create a new record
      console.log(`Creating new user record with Notion IDs for user: ${userId}`);
      await pool.query(`
        INSERT INTO user_tokens (user_id, notion_task_db_id, notion_page_id, updated_at)
        VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
      `, [userId, taskDbId, pageId]);
    } else {
      // User exists, update the record
      console.log(`Updating Notion IDs for existing user: ${userId}`);
      await pool.query(`
        UPDATE user_tokens 
        SET notion_task_db_id = $2, 
            notion_page_id = $3,
            updated_at = CURRENT_TIMESTAMP
        WHERE user_id = $1
      `, [userId, taskDbId, pageId]);
    }
    
    console.log(`Successfully saved Notion task database ID for user: ${userId}`);
    return true;
  } catch (error) {
    console.error(`Database error while saving Notion task database ID for user ${userId}:`, error);
    return false;
  }
}

// Add a deleteUserToken function
async function deleteUserToken(userId) {
  if (!userId) {
    console.error('deleteUserToken called with null or undefined userId');
    return { success: false, error: 'Invalid user ID' };
  }
  
  try {
    console.log(`Attempting to delete token for user: ${userId}`);
    const result = await pool.query('DELETE FROM user_tokens WHERE user_id = $1 RETURNING user_id', [userId]);
    
    if (result.rowCount === 0) {
      console.log(`No token found to delete for user: ${userId}`);
      return { success: false, error: 'User not found' };
    }
    
    console.log(`Successfully deleted token for user: ${userId}`);
    return { success: true };
  } catch (error) {
    console.error(`Database error while deleting token for user ${userId}:`, error);
    return { success: false, error: error.message };
  }
}

module.exports = {
  connectDB,
  saveUserToken,
  getUserToken,
  getUserTokens,
  userExists,
  saveUserNotionIds,
  saveNotionTaskDatabaseId,
  getUserNotionIds,
  deleteUserToken
}; 