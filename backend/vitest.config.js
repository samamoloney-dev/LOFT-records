const { defineConfig } = require('vitest/config');

module.exports = defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['./tests/globalSetup.js'],
    setupFiles: ['./tests/setup.js'],
    fileParallelism: false,
    // The first test of a run also builds the database from every migration.
    testTimeout: 60000,
    hookTimeout: 120000,
  },
});
