# Anti-Raid Discord Bot

Advanced Discord anti-raid bot with role whitelist system and automated backup/restore functionality.

## Features

- **Anti-Raid Protection**: Automatically detects and prevents raid attacks
- **Role Whitelist System**: Configurable role-based permissions
- **Channel Protection**: Prevents unauthorized channel creation/deletion
- **Automated Backups**: Guild snapshots with MongoDB storage
- **Message Filtering**: Spam, mention, and link protection
- **Bot Management**: Anti-bot addition enforcement

## Setup

### Environment Variables

Create a `.env` file in the root directory:

```env
DISCORD_TOKEN=your_discord_bot_token
MONGODB_URI=your_mongodb_connection_string
DEV_IDS=user_id_1,user_id_2
DEV_ROLE_IDS=role_id_1,role_id_2
PUNISH_UNAUTHORIZED_CHANNEL_ACTOR=timeout
PUNISH_DURATION_MIN=10
ANTI_CHANNEL_CREATE_ENABLED=true
ANTI_CHANNEL_DELETE_ENABLED=true
```

### Installation

```bash
npm install
```

### Running

```bash
# Development
npm run dev

# Production
npm start
```

## Deployment

### Railway

1. Connect your GitHub repository to Railway
2. Set environment variables in Railway dashboard
3. Deploy automatically from main branch

### Environment Variables for Railway

- `DISCORD_TOKEN`: Your Discord bot token
- `MONGODB_URI`: MongoDB connection string
- `DEV_IDS`: Comma-separated list of developer user IDs
- `DEV_ROLE_IDS`: Comma-separated list of developer role IDs
- `NODE_ENV`: Set to "production"

## Commands

- `/snapshot` - Create manual backup
- `/restore` - Restore from backup
- `/config` - View/modify bot configuration
- `/raidmode` - Toggle raid mode

## License

MIT
