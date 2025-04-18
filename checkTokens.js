require('dotenv').config();
const { Pool } = require('pg');

// Use Heroku's DATABASE_URL environment variable
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false // Required for Heroku Postgres
  }
});

async function checkTokens() {
  try {
    const result = await pool.query('SELECT * FROM user_tokens');
    console.log('Current tokens in database:');
    result.rows.forEach(row => {
      // Only show first few characters of token for security
      const truncatedToken = row.token.substring(0, 12) + '...';
      console.log(`User ID: ${row.user_id}, Token Prefix: ${truncatedToken}, Updated: ${row.updated_at}`);
    });
  } catch (error) {
    console.error('Error checking tokens:', error);
  } finally {
    await pool.end();
  }
}

checkTokens(); 