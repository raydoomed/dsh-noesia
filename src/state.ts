import type { RtcCredentials } from './vidu.ts'

export type CompanionPhase = 'idle' | 'connecting' | 'live' | 'error'

export interface CompanionState {
  readonly sessionId: string
  readonly configured: boolean
  readonly phase: CompanionPhase
  readonly speaking: boolean
  readonly voiceId: string
  readonly rtc: RtcCredentials | null
  readonly billed: number | null
  readonly error: string | null
}
