import { NextRequest, NextResponse } from 'next/server';
import { Type } from '@google/genai';
import { GEMINI_MODEL, getGeminiClient } from '@/lib/gemini';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const {
      query,
      deviceContext,
      activeModule,
      bootHeaderSummary,
      recentErrors = [],
    } = body as {
      query?: string;
      deviceContext?: Record<string, unknown>;
      activeModule?: string;
      bootHeaderSummary?: Record<string, unknown> | null;
      recentErrors?: string[];
    };

    if (!query || typeof query !== 'string' || !query.trim()) {
      return NextResponse.json({ error: 'Query text is required.' }, { status: 400 });
    }

    const ai = getGeminiClient();

    const prompt = [
      `Engineer Question: ${query}`,
      `Current Workspace View: ${activeModule || 'flasher'}`,
      deviceContext ? `Device Telemetry: ${JSON.stringify(deviceContext)}` : '',
      bootHeaderSummary ? `Loaded Boot Image Header: ${JSON.stringify(bootHeaderSummary)}` : '',
      recentErrors.length > 0 ? `Recent Error Lines:\n${recentErrors.join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: prompt,
      config: {
        systemInstruction:
          'You are an expert Linux Android systems advisor embedded inside HAF-Lab (Heimdall, ADB, Fastboot, mkbootimg, Kconfig). Answer clearly with exact Linux commands, accurate flags, and safety notes. Never invent non-existent flags.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            answer: {
              type: Type.STRING,
              description: 'Concise, authoritative engineering guidance answering the user query.',
            },
            commands: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  command: { type: Type.STRING },
                  description: { type: Type.STRING },
                  risk: { type: Type.STRING, description: 'SAFE, ELEVATED, or DESTRUCTIVE' },
                },
              },
            },
          },
          required: ['answer', 'commands'],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim());
    return NextResponse.json({ result: parsed });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to query Gemini command advisor.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
