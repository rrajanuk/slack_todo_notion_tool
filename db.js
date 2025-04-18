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
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('Connected to Postgres database');
  } catch (error) {
    console.error('Postgres connection error:', error);
  }
}

async function saveUserToken(userId, token) {
  try {
    const query = `
      INSERT INTO user_tokens (user_id, token, updated_at)
      VALUES ($1, $2, CURRENT_TIMESTAMP)
      ON CONFLICT (user_id) 
      DO UPDATE SET token = $2, updated_at = CURRENT_TIMESTAMP
    `;
    await pool.query(query, [userId, token]);
    console.log(`Saved token for user: ${userId}`);
  } catch (error) {
    console.error('Error saving user token:', error);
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

module.exports = {
  connectDB,
  saveUserToken,
  getUserToken,
  userExists
}; 