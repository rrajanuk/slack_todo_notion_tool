const DAYS = {
  'sunday': 0,
  'monday': 1,
  'tuesday': 2,
  'wednesday': 3,
  'thursday': 4,
  'friday': 5,
  'saturday': 6
};

/**
 * Parses a text string for common date phrases and returns a YYYY-MM-DD date string
 * @param {string} text - The text to parse for date information
 * @returns {string|null} - The parsed date in YYYY-MM-DD format or null if no date found
 */
function parseDueDate(text) {
  if (!text) return null;

  const lowerText = text.toLowerCase();
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // Handle "tomorrow"
  if (lowerText.includes('tomorrow')) {
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    return formatDate(tomorrow);
  }

  // Handle "next [day]"
  const nextDayMatch = lowerText.match(/next\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)/i);
  if (nextDayMatch) {
    const targetDay = DAYS[nextDayMatch[1].toLowerCase()];
    const nextDay = new Date(today);
    nextDay.setDate(nextDay.getDate() + ((7 - nextDay.getDay() + targetDay) % 7 || 7));
    return formatDate(nextDay);
  }

  // Handle "by [day]"
  const byDayMatch = lowerText.match(/by\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)/i);
  if (byDayMatch) {
    const targetDay = DAYS[byDayMatch[1].toLowerCase()];
    const byDay = new Date(today);
    const daysUntil = (targetDay - byDay.getDay() + 7) % 7;
    byDay.setDate(byDay.getDate() + daysUntil);
    return formatDate(byDay);
  }

  // Handle "in X days"
  const inDaysMatch = lowerText.match(/in\s+(\d+)\s+days?/i);
  if (inDaysMatch) {
    const days = parseInt(inDaysMatch[1]);
    const futureDate = new Date(today);
    futureDate.setDate(futureDate.getDate() + days);
    return formatDate(futureDate);
  }

  return null;
}

/**
 * Formats a Date object as YYYY-MM-DD
 * @param {Date} date - The date to format
 * @returns {string} - The formatted date string
 */
function formatDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

module.exports = {
  parseDueDate,
}; 