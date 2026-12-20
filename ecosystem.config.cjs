module.exports = {
  apps: [
    {
      name: 'wsai',
      cwd: '/opt/wsai',
      script: 'src/server.js',
      instances: 1,
      exec_mode: 'fork',
      node_args: ['--max-old-space-size=256'],   // 限制 V8 堆 256MB，小内存机器上更稳
      autorestart: true,
      max_restarts: 30,
      restart_delay: 3000,
      max_memory_restart: '380M',
      kill_timeout: 5000,
      time: true,
      env: { NODE_ENV: 'production' },
      out_file: '/opt/wsai/logs/out.log',
      error_file: '/opt/wsai/logs/err.log',
      merge_logs: true,
    },
  ],
};