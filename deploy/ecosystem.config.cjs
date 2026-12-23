module.exports = {
  apps: [
    {
      name: 'smart-wh-api',
      cwd: '/home/germton/germton_services/smart-wh.5/api',
      script: 'src/server.mjs',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '512M',
      kill_timeout: 5000,
      env: {
        NODE_ENV: 'production',
        API_HOST: '127.0.0.1',
        PORT: 4005,
      },
      time: true,
    },
  ],
};
