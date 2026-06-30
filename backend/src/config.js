import 'dotenv/config';

const required = ['INX_REST_URL', 'INX_WS_URL', 'INX_API_KEY', 'INX_API_SECRET'];
for (const key of required) {
  if (!process.env[key]) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
}

export const config = {
  port: parseInt(process.env.PORT ?? '3001', 10),
  inxRestUrl: process.env.INX_REST_URL,
  inxWsUrl: process.env.INX_WS_URL,
  inxApiKey: process.env.INX_API_KEY,
  inxApiSecret: process.env.INX_API_SECRET,
};
