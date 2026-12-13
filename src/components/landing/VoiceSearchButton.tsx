'use client';

/**
 * The microphone inside the home page's search box (from 640 px; a phone has
 * it in the middle of the bottom bar): opens the voice assistant
 * (FloatingVoice listens for `kr:voice-open`), so the page has one way in to
 * it instead of a second card or a second floating button.
 */
import { Mic } from 'lucide-react';

export function VoiceSearchButton({ className }: { className: string }) {
  return (
    <button type="button" onClick={() => window.dispatchEvent(new Event('kr:voice-open'))} aria-label="Ask by voice" title="Ask by voice" className={className}>
      <Mic className="h-5 w-5" aria-hidden />
    </button>
  );
}
