module.exports = {
  apps: [
    {
      name: 'nutrinest-agent',
      script: 'npm',
      args: 'start',
      cwd: __dirname,
      instances: 1,
      autorestart: true,
      watch: false,
      max_restarts: 20,
      restart_delay: 10000,
      env: {
        NODE_ENV: 'production',
        CONTINUOUS: '1',
        CYCLE_DELAY_MS: '1800000',
        SUPERMARKET: 'tesco'
      }
    }
  ]
};
