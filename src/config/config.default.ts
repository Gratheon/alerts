const config = {

	// use paid messaging service by twilio
	// https://console.twilio.com/us1/develop/sms/services
	twilio:{
		accountSid: '',
		authToken: '',
		messagingServiceSid: ''
	},


	schemaRegistryHost: `http://gql-schema-registry:3000`,
	selfUrl: "alerts:4560",

	// sources of hives and metrics for alert rules
	swarmApiUrl: process.env.SWARM_API_URL || 'http://swarm-api:8100',
	telemetryApiUrl: process.env.TELEMETRY_API_URL || 'http://telemetry-api:8600',

	// how often alert rules are evaluated, 0 disables evaluation
	alertEvaluationIntervalSeconds: process.env.ALERT_EVALUATION_INTERVAL_SECONDS || '60',

	postgres: {
		host: process.env.DB_HOST || 'postgres',
		port: process.env.DB_PORT || '5432',
		user: process.env.DB_USER || 'test',
		password: process.env.DB_PASSWORD || 'test',
		database: process.env.DB_NAME || 'alerts',
		// optional pool limits, defaults live in src/storage.ts
		poolSize: process.env.DB_POOL_SIZE,
		idleTimeoutMilliseconds: process.env.DB_IDLE_TIMEOUT_MS,
	},

	// this must match graphql-router
	JWT_KEY: '',
	
	// AWS SES for email delivery
	aws: {
		region: 'eu-west-1',
		accessKeyId: '',
		secretAccessKey: '',
		sesFromEmail: 'pilot@gratheon.com'
	},
	
	// Telegram Bot API
	telegram: {
		botToken: ''
	},
	telegramApiUrl: 'https://api.telegram.org',

	// receives /start messages that link chats to users. Telegram allows one consumer per bot token,
	// so enable it in a single environment only
	telegramPollingEnabled: process.env.TELEGRAM_POLLING_ENABLED === 'true',
	
	clarifai: {
		translation_PAT: ''
	},
};

export default config;
