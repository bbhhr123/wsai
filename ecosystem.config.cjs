module.exports = {
  apps: [
    {
      name: 'wsai',
      cwd: '/opt/wsai',
      script: 'src/server.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_restarts: 30,
      restart_delay: 3000,
      max_memory_restart: '350M',
      time: true,
      env: { NODE_ENV: 'production' },
      out_file: '/opt/wsai/logs/out.log',
      error_file: '/opt/wsai/logs/err.log',
      merge_logs: true,
    },
  ],
};