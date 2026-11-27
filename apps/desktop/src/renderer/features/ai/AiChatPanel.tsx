import { ArrowUp, MessageSquare } from "lucide-react";
import { useState } from "react";

export function AiChatPanel() {
  const [draft, setDraft] = useState("");
  return <section className="ai-chat-panel" aria-label="AI chat">
    <div className="ai-chat-empty">
      <MessageSquare aria-hidden="true" />
      <strong>Chat with AI</strong>
      <p>Ask about your LaTeX, improve your writing, or explain a compile error.</p>
    </div>
    <div className="ai-chat-composer">
      <p id="ai-connection-status" className="ai-chat-status">AI chat is not connected yet. Sending will be available once an AI service is configured.</p>
      <div className="ai-chat-input">
        <textarea aria-label="Message AI" aria-describedby="ai-connection-status" placeholder="Ask about your document…" rows={3} value={draft} onChange={event => setDraft(event.target.value)} />
        <button className="button button-primary" type="button" aria-label="Send message" disabled title="Connect an AI service to send messages"><ArrowUp aria-hidden="true" /></button>
      </div>
    </div>
  </section>;
}
