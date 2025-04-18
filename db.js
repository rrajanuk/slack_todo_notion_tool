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
  try {
    const result = await pool.query('SELECT token FROM user_tokens WHERE user_id = $1', [userId]);
    return result.rows.length > 0 ? result.rows[0].token : null;
  } catch (error) {
    console.error('Error getting user token:', error);
    return null;
  }
}

module.exports = {
  connectDB,
  saveUserToken,
  getUserToken
}; 