# Node.js 24 LTS — the same major version Vercel builds with.
# https://hub.docker.com/_/node
FROM node:24-slim

WORKDIR /usr/src/app

# pnpm, pinned to package.json#packageManager.
RUN npm install --global pnpm@10.34.9

# Install exactly the locked dependency versions (cached until they change).
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

# Copy the source and build.
COPY . .
RUN pnpm build

ENV NODE_ENV=production
EXPOSE 3000
CMD ["pnpm", "start"]
