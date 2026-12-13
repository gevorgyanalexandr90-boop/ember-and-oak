// Vercel runs this file as a serverless function for every /api/* request
// (see vercel.json). Locally, `node server.js` runs the same code.
module.exports = require("../server").handler;
