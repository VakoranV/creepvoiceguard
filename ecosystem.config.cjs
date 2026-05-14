module.exports = {
  apps: [
    {
      name: 'creep-voiceguard',
      cwd: __dirname,
      script: './src/index.js',
      interpreter: 'node',
      watch: false,
      autorestart: true,
      restart_delay: 5000,
      max_restarts: 50,
      min_uptime: '10s',
      max_memory_restart: '750M',
      env: {
        NODE_ENV: 'production'
      },
      error_file: './logs/pm2-error.log',
      out_file: './logs/pm2-output.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss'
    }
  ]
};
