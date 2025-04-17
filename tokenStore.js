const path = require('path');
const fs = require('fs');
const DB = path.join(__dirname, 'userTokens.json');

// read helper
function read() {
  try { return JSON.parse(fs.readFileSync(DB, 'utf8')); }
  catch { return {}; }
}

// write helper (atomic)
function write(data) {
  fs.writeFileSync(DB, JSON.stringify(data, null, 2));
}

exports.saveUserToken = (userId, token) => {
  const db = read();
  db[userId] = token;
  write(db);
  console.log(`Saved token for user: ${userId}`);
};

exports.getUserToken = (userId) => read()[userId] || null; 