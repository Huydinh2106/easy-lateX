import { AlertTriangle, Check, KeyRound, ShieldCheck, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import type {
  AiApprovalPolicy,
  AiProviderSource,
  AiSettings,
  AiSettingsUpdateInput
} from "@easy-latex/shared-types";
import { Dialog } from "../../components/Dialog";

interface Props {
  settings: AiSettings;
  onSave(input: AiSettingsUpdateInput): Promise<boolean>;
  onClose(): void;
}

export function AiSettingsDialog({ settings, onSave, onClose }: Props) {
  const [approvalPolicy, setApprovalPolicy] = useState<AiApprovalPolicy>(settings.approvalPolicy);
  const [autoCompile, setAutoCompile] = useState(settings.autoCompile);
  const [maxCompileRetries, setMaxCompileRetries] = useState(settings.maxCompileRetries);
  const [providerSource, setProviderSource] = useState<AiProviderSource>(settings.providerSource);
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState(settings.ollamaBaseUrl);
  const [ollamaModel, setOllamaModel] = useState(settings.ollamaModel);
  const [byokBaseUrl, setByokBaseUrl] = useState(settings.byokBaseUrl);
  const [byokModel, setByokModel] = useState(settings.byokModel);
  const [byokApiKeyInput, setByokApiKeyInput] = useState("");
  const [clearStoredKey, setClearStoredKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isAdvancedCustom = providerSource !== "gateway";
  const hasSavedKey = settings.hasByokApiKey && !clearStoredKey;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const payload: AiSettingsUpdateInput = {
        approvalPolicy,
        autoCompile,
        maxCompileRetries,
        providerSource,
        ollamaBaseUrl: ollamaBaseUrl.trim(),
        ollamaModel: ollamaModel.trim(),
        byokBaseUrl: byokBaseUrl.trim(),
        byokModel: byokModel.trim()
      };
      if (clearStoredKey) {
        payload.byokApiKey = null;
      } else if (byokApiKeyInput.trim()) {
        payload.byokApiKey = byokApiKeyInput.trim();
      }
      const ok = await onSave(payload);
      if (ok) {
        onClose();
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Không thể lưu cài đặt AI.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      title="Cài đặt AI Agent"
      description="Tùy chỉnh chính sách an toàn, tự động biên dịch và tùy chọn nhà cung cấp nâng cao."
      busy={saving}
      onClose={onClose}
    >
      <form className="ai-settings-form" onSubmit={event => void handleSubmit(event)}>
        <div className="ai-settings-group">
          <label className="ai-settings-label" htmlFor="ai-approval-policy">
            Chính sách duyệt thay đổi tệp
          </label>
          <select
            id="ai-approval-policy"
            data-autofocus
            className="ai-settings-select"
            value={approvalPolicy}
            disabled={saving}
            onChange={event => setApprovalPolicy(event.target.value as AiApprovalPolicy)}
          >
            <option value="auto-safe">Tự áp dụng an toàn (Mặc định)</option>
            <option value="ask-every-edit">Hỏi xác nhận trước mọi chỉnh sửa</option>
          </select>
          <p className="ai-settings-hint">
            {approvalPolicy === "auto-safe"
              ? "Tự áp dụng viết/chỉnh/sửa kèm Diff & Hoàn tác 1-click; luôn hỏi xác nhận khi xóa tệp/thư mục hoặc ghi đè hơn 50%."
              : "Agent sẽ tạm dừng chờ bạn xem Diff và bấm Chấp nhận trước mọi thao tác tạo, sửa, đổi tên hoặc xóa tệp."}
          </p>
        </div>

        <div className="ai-settings-group">
          <label className="ai-settings-checkbox">
            <input
              type="checkbox"
              checked={autoCompile}
              disabled={saving}
              onChange={event => setAutoCompile(event.target.checked)}
            />
            <span>Tự động biên dịch &amp; tự sửa lỗi LaTeX sau khi chỉnh sửa</span>
          </label>
          <div className="ai-settings-inline-row">
            <label htmlFor="ai-compile-retries">Số lần tự sửa tối đa mỗi lượt</label>
            <select
              id="ai-compile-retries"
              className="ai-settings-select ai-settings-select-compact"
              value={maxCompileRetries}
              disabled={saving || !autoCompile}
              onChange={event => setMaxCompileRetries(Number(event.target.value))}
            >
              {[1, 2, 3, 4, 5].map(count => (
                <option key={count} value={count}>{count} lần</option>
              ))}
            </select>
          </div>
        </div>

        <p className="ai-settings-privacy-note">
          <ShieldCheck aria-hidden="true" />
          <span>
            Đang dùng dịch vụ AI miễn phí của Easy LaTeX. Chỉ nội dung tệp liên quan trong cuộc trò chuyện được gửi để xử lý.
          </span>
        </p>

        <details className="ai-settings-advanced" open={isAdvancedCustom}>
          <summary>Nâng cao: Dùng API Key riêng (BYOK) hoặc Ollama cục bộ</summary>
          <div className="ai-settings-advanced-body">
            <div className="ai-settings-group">
              <label className="ai-settings-label" htmlFor="ai-provider-source">
                Nguồn mô hình AI
              </label>
              <select
                id="ai-provider-source"
                className="ai-settings-select"
                value={providerSource}
                disabled={saving}
                onChange={event => setProviderSource(event.target.value as AiProviderSource)}
              >
                <option value="gateway">Easy LaTeX Miễn phí (Không cần key · Mặc định)</option>
                <option value="ollama">Ollama cục bộ (Chạy offline miễn phí)</option>
                <option value="byok-gemini">Google Gemini API Key riêng (BYOK)</option>
                <option value="byok-openai">OpenAI-compatible API Key riêng (BYOK)</option>
              </select>
            </div>

            {providerSource === "ollama" ? (
              <>
                <div className="ai-settings-group">
                  <label className="ai-settings-label" htmlFor="ai-ollama-url">Địa chỉ Ollama</label>
                  <input
                    id="ai-ollama-url"
                    type="url"
                    className="ai-settings-input"
                    value={ollamaBaseUrl}
                    disabled={saving}
                    onChange={event => setOllamaBaseUrl(event.target.value)}
                    placeholder="http://127.0.0.1:11434/v1"
                  />
                </div>
                <div className="ai-settings-group">
                  <label className="ai-settings-label" htmlFor="ai-ollama-model">Tên mô hình Ollama</label>
                  <input
                    id="ai-ollama-model"
                    type="text"
                    className="ai-settings-input"
                    value={ollamaModel}
                    disabled={saving}
                    onChange={event => setOllamaModel(event.target.value)}
                    placeholder="qwen2.5-coder:7b"
                  />
                </div>
              </>
            ) : null}

            {providerSource === "byok-gemini" || providerSource === "byok-openai" ? (
              <>
                {providerSource === "byok-openai" ? (
                  <div className="ai-settings-group">
                    <label className="ai-settings-label" htmlFor="ai-byok-url">API Base URL</label>
                    <input
                      id="ai-byok-url"
                      type="url"
                      className="ai-settings-input"
                      value={byokBaseUrl}
                      disabled={saving}
                      onChange={event => setByokBaseUrl(event.target.value)}
                      placeholder="https://api.openai.com/v1"
                    />
                  </div>
                ) : null}

                <div className="ai-settings-group">
                  <label className="ai-settings-label" htmlFor="ai-byok-model">Tên mô hình</label>
                  <input
                    id="ai-byok-model"
                    type="text"
                    className="ai-settings-input"
                    value={byokModel}
                    disabled={saving}
                    onChange={event => setByokModel(event.target.value)}
                    placeholder={providerSource === "byok-gemini" ? "gemini-2.5-flash" : "gpt-4o-mini"}
                  />
                </div>

                <div className="ai-settings-group">
                  <label className="ai-settings-label" htmlFor="ai-byok-key">
                    API Key (lưu mã hóa trong Keychain hệ thống)
                  </label>
                  <input
                    id="ai-byok-key"
                    type="password"
                    autoComplete="off"
                    className="ai-settings-input"
                    value={byokApiKeyInput}
                    disabled={saving}
                    onChange={event => {
                      setByokApiKeyInput(event.target.value);
                      if (clearStoredKey) setClearStoredKey(false);
                    }}
                    placeholder={hasSavedKey ? "Đã lưu API key · nhập key mới để thay thế" : "Dán API key của bạn…"}
                  />
                  {hasSavedKey ? (
                    <div className="ai-settings-key-status">
                      <span><KeyRound aria-hidden="true" /> Đã lưu API key bảo mật</span>
                      <button
                        type="button"
                        className="ai-settings-link-danger"
                        disabled={saving}
                        onClick={() => {
                          setClearStoredKey(true);
                          setByokApiKeyInput("");
                        }}
                      >
                        <Trash2 aria-hidden="true" />
                        <span>Xóa key</span>
                      </button>
                    </div>
                  ) : null}
                  {!settings.secureStorageAvailable ? (
                    <p className="ai-settings-warning">
                      <AlertTriangle aria-hidden="true" />
                      <span>Hệ thống không hỗ trợ mã hóa Keychain; API key chỉ giữ trong bộ nhớ phiên hiện tại và không ghi ra đĩa.</span>
                    </p>
                  ) : null}
                </div>
              </>
            ) : null}
          </div>
        </details>

        {error ? (
          <div className="ai-inline-alert" role="alert">
            <AlertTriangle aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}

        <div className="dashboard-dialog-actions">
          <button type="button" className="button button-secondary" disabled={saving} onClick={onClose}>
            Hủy
          </button>
          <button type="submit" className="button button-primary" disabled={saving}>
            <Check aria-hidden="true" />
            <span>{saving ? "Đang lưu…" : "Lưu cài đặt"}</span>
          </button>
        </div>
      </form>
    </Dialog>
  );
}
