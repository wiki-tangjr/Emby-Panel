import { NextResponse } from 'next/server';

import { prisma } from '@/lib/prisma';

// Keep the persisted key stable for existing installations. The customer-facing
// concept is now the代理商 console; `/api/team` remains an internal compatibility route.
export const AGENT_MANAGEMENT_SETTING_KEY = 'team_management_enabled';
export const AGENT_MANAGEMENT_DISABLED_MESSAGE = '代理商功能已关闭';
export const AGENT_PLAN_REQUIRED_MESSAGE = '请先开通代理商方案';
export const TEAM_MANAGEMENT_SETTING_KEY = AGENT_MANAGEMENT_SETTING_KEY;
export const TEAM_MANAGEMENT_DISABLED_MESSAGE = AGENT_MANAGEMENT_DISABLED_MESSAGE;
export const TEAM_PLAN_REQUIRED_MESSAGE = AGENT_PLAN_REQUIRED_MESSAGE;

/**
 * Missing settings intentionally mean enabled. This preserves the behavior of
 * installations created before the setting existed while allowing an explicit
 * `false` value to close the customer-facing team console.
 */
export async function isTeamManagementEnabled() {
  const setting = await prisma.systemSetting.findUnique({
    where: { key: AGENT_MANAGEMENT_SETTING_KEY },
    select: { value: true },
  });
  return setting?.value !== 'false';
}

export function teamManagementDisabledResponse() {
  return NextResponse.json(
    { ok: false, error: AGENT_MANAGEMENT_DISABLED_MESSAGE },
    { status: 403 },
  );
}

export function teamPlanRequiredResponse() {
  return NextResponse.json(
    { ok: false, error: AGENT_PLAN_REQUIRED_MESSAGE },
    { status: 400 },
  );
}
