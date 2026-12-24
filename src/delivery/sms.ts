const twilio = require('twilio');
import config from '../config/index';
import { logger } from '../logger';

let twilioClient;

// WHY: twilio() throws without credentials, which must fail a single delivery and not the service startup
function getTwilioClient() {
    twilioClient ??= twilio(config.twilio.accountSid, config.twilio.authToken);
    return twilioClient;
}

export interface SmsDeliveryResult {
    success: boolean;
    messageSid?: string;
    error?: string;
}

/**
 * Send an alert SMS via Twilio
 * @param to - Recipient phone number (E.164 format, e.g., +1234567890)
 * @param message - Plain text message body
 * @returns Promise with delivery result
 */
export async function sendAlertSms({
    to,
    message
}: {
    to: string;
    message: string;
}): Promise<SmsDeliveryResult> {
    try {
        const response = await getTwilioClient().messages.create({
            body: message,
            messagingServiceSid: config.twilio.messagingServiceSid,
            to: to,
        });
        
        logger.info('Alert SMS sent successfully via Twilio', { 
            messageSid: response.sid,
            to,
            status: response.status
        });
        
        return {
            success: true,
            messageSid: response.sid
        };
    } catch (error: any) {
        logger.error('Failed to send alert SMS via Twilio', { 
            error: error.message || error, 
            to 
        });
        
        return {
            success: false,
            error: error.message || 'Unknown error sending SMS'
        };
    }
}
