import { NextResponse } from 'next/server';
import { initializeDb, queryFirst } from '@/lib/db';

export async function GET() {
  await initializeDb();
  const row = await queryFirst<{ ok: number }>('SELECT 1 AS ok');
  return NextResponse.json({ ok: row?.ok === 1 });
}
