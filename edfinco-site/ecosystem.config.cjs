// pm2 process file for the self-hosted server (nginx in front, see docs/server-setup.md).
//   pm2 start ecosystem.config.cjs     first start
//   pm2 reload edfinco-site            after `npm run build`
// Secrets and APP_URL come from .env, which Next.js loads itself.
module.exports = {
  apps: [
    {
      name: "edfinco-site",
      cwd: __dirname,
      script: "node_modules/next/dist/bin/next",
      // Localhost only: nginx is the only way in from the internet.
      args: "start -H 127.0.0.1 -p 3000",
      exec_mode: "fork",
      instances: 1,
      // The server has 512 MB of RAM.
      node_args: "--max-old-space-size=256",
      max_memory_restart: "350M",
      autorestart: true,
      restart_delay: 5000,
      kill_timeout: 10000,
      time: true,
      env: {
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  ],
};
