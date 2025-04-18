require('dotenv').config();
const { Pool } = require('pg');

// Use Heroku's DATABASE_URL environment variable
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false // Required for Heroku Postgres
  }
});

async function initializeDatabase() {
  try {
    // Create the userTokens table if it doesn't exist
    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_tokens (
        user_id TEXT PRIMARY KEY,
        token TEXT NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Insert sample users for testing
    const sampleUsers = [
      { userId: 'U07L50TRF0T', token: 'xoxp-example-user-token-1' },
      { userId: 'U084WN43KRP', token: 'xoxp-example-user-token-2' }
    ];

    for (const user of sampleUsers) {
      await pool.query(`
        INSERT INTO user_tokens (user_id, token)
        VALUES ($1, $2)
        ON CONFLICT (user_id) DO UPDATE SET token = $2, updated_at = CURRENT_TIMESTAMP
      `, [user.userId, user.token]);
    }

    console.log('Database initialized with sample users!');
    
    // List all users in the database
    const result = await pool.query('SELECT user_id, token FROM user_tokens');
    console.log('Current users in database:');
    result.rows.forEach(row => {
      console.log(`- User ID: ${row.user_id}, Token: ${row.token}`);
    });

  } catch (error) {
    console.error('Error initializing database:', error);
  } finally {
    await pool.end();
  }
}

initializeDatabase(); 