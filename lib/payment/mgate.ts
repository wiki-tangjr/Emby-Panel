
import axios from 'axios';
import crypto from 'crypto';

export class MGate {
    private config: any;

    constructor(config: any) {
        this.config = config;
    }

    private sign(params: Record<string, any>): string {
        const sortedKeys = Object.keys(params).sort();
        let signStr = '';
        
        for (const key of sortedKeys) {
            if (key !== 'signature' && params[key] !== undefined && params[key] !== null) {
                signStr += `${key}=${params[key]}&`;
            }
        }
        
        signStr += this.config.app_secret;
        return crypto.createHash('md5').update(signStr).digest('hex');
    }

    public async purchase(order: any): Promise<string> {
        // Ensure no trailing slash in domain
        const appUrl = (process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:5001').replace(/\/$/, '');
        const domain = this.config.notify_domain 
            ? this.config.notify_domain.replace(/\/$/, '') 
            : appUrl;

        const notifyUrl = `${domain}/api/payment/notify/mgate`;

        const params = {
            appid: this.config.app_id,
            order_id: order.id.toString(),
            amount: order.amount.toFixed(2),
            currency: this.config.source_currency || 'CNY',
            return_url: `${appUrl}/user/fund-orders`,
            notify_url: notifyUrl,
        };

        const signature = this.sign(params);
        
        try {
            const response = await axios.post(`${this.config.api_url}/v1/gateway/fetch`, {
                ...params,
                signature
            });
            
            if (response.data.code === 0 || response.data.code === 200) {
                return response.data.data.payment_url;
            }
            throw new Error(response.data.message);
        } catch (e: any) {
            console.error('MGate Create Error:', e.response?.data || e.message);
            throw new Error('Failed to create MGate payment');
        }
    }

    public verify(params: Record<string, any>): boolean {
        const signature = this.sign(params);
        return signature === params.signature;
    }
}
