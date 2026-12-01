
import axios from 'axios';
import crypto from 'crypto';

export class Coinbase {
    private config: any;

    constructor(config: any) {
        this.config = config;
    }

    public async purchase(order: any): Promise<string> {
        try {
            const appUrl = (process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:5001').replace(/\/$/, '');
            const response = await axios.post(
                `${this.config.api_url || 'https://api.commerce.coinbase.com'}/charges`,
                {
                    name: `Recharge #${order.id}`,
                    description: 'Balance Recharge',
                    local_price: {
                        amount: order.amount.toFixed(2),
                        currency: 'CNY'
                    },
                    pricing_type: 'fixed_price',
                    metadata: {
                        order_id: order.id
                    },
                    redirect_url: `${appUrl}/user/fund-orders`,
                    cancel_url: `${appUrl}/user/fund-orders`
                },
                {
                    headers: {
                        'X-CC-Api-Key': this.config.api_key,
                        'X-CC-Version': '2018-03-22'
                    }
                }
            );

            return response.data.data.hosted_url;
        } catch (error: any) {
            console.error('Coinbase Create Charge Error:', error.response?.data || error.message);
            throw new Error('Failed to create Coinbase charge');
        }
    }

    public verify(body: string, signature: string): boolean {
        const hmac = crypto.createHmac('sha256', this.config.webhook_secret);
        const digest = hmac.update(body).digest('hex');
        return signature === digest;
    }
}
