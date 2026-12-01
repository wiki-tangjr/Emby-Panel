const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function main() {
  const planCount = await prisma.plan.count();

  if (planCount === 0) {
    await prisma.plan.createMany({
      data: [
        {
          name: '标准观影月卡',
          price: 29,
          cycle: 'month',
          duration: 30,
          traffic: 500,
          features: JSON.stringify(['4K / HDR / Dolby 画质', '全平台无广告访问', '播放记录云端同步', '多设备同时在线']),
          isPopular: true,
          sortOrder: 30,
          isActive: true,
        },
        {
          name: '高阶观影季卡',
          price: 79,
          cycle: 'quarter',
          duration: 90,
          traffic: 1500,
          features: JSON.stringify(['更长有效期', '大流量观影配额', '适合重度影音用户', '社区与客服支持']),
          isPopular: false,
          sortOrder: 20,
          isActive: true,
        },
        {
          name: '代理商流量年卡',
          price: 299,
          cycle: 'year',
          duration: 365,
          traffic: 4096,
          features: JSON.stringify(['全年观影权益', '代理商流量池共享使用', '最高 4096 GB 配额', '优先服务支持']),
          isPopular: false,
          sortOrder: 10,
          isActive: true,
        },
      ],
    });
  }

  const defaults = {
    site_contact_email: 'support@shiyu.media',
    site_docs_url: '/docs',
    site_media_url: '',
    social_telegram: '',
    social_telegram_enabled: 'false',
    media_lines: '',
    team_management_enabled: 'true',
    tg_cmd_plans_enabled: 'false',
    tg_cmd_purchase_enabled: 'false',
    tg_cmd_playback_enabled: 'false',
    tg_cmd_request_enabled: 'false',
    tg_cmd_contact_enabled: 'false',
    tg_cmd_register_enabled: 'false',
    tg_broadcast_enabled: 'false',
  };

  for (const [key, value] of Object.entries(defaults)) {
    await prisma.systemSetting.upsert({
      where: { key },
      update: { value, isPublic: true },
      create: { key, value, isPublic: true },
    });
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
