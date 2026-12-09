import { Button, Field, Modal, inputClass } from '@/components/ui';

export type QuickClientModalProps = {
  isOpen: boolean;
  onClose: () => void;
  creatingClient: boolean;
  name: string;
  onNameChange: (val: string) => void;
  company: string;
  onCompanyChange: (val: string) => void;
  phone: string;
  onPhoneChange: (val: string) => void;
  email: string;
  onEmailChange: (val: string) => void;
  preferences: string;
  onPreferencesChange: (val: string) => void;
  onSubmit: (e: React.FormEvent) => void;
};

export function QuickClientModal({
  isOpen,
  onClose,
  creatingClient,
  name,
  onNameChange,
  company,
  onCompanyChange,
  phone,
  onPhoneChange,
  email,
  onEmailChange,
  preferences,
  onPreferencesChange,
  onSubmit,
}: QuickClientModalProps) {
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      loading={creatingClient}
      title="Quick Add Client"
      maxWidthClass="max-w-md"
      zIndexClass="z-[70]"
    >
      <p className="text-xs text-slate-500 -mt-2 mb-3">
        Add client without leaving order creation
      </p>
      <form onSubmit={onSubmit} className="space-y-3.5">
        <Field label="Client Name" required>
          <input
            type="text"
            className={inputClass}
            placeholder="e.g. John Doe"
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            required
            autoFocus
          />
        </Field>
        <Field label="Company / Brand Name">
          <input
            type="text"
            className={inputClass}
            placeholder="e.g. Maison de Luxe"
            value={company}
            onChange={(e) => onCompanyChange(e.target.value)}
          />
        </Field>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Phone">
            <input
              type="tel"
              className={inputClass}
              placeholder="+91 98765 43210"
              value={phone}
              onChange={(e) => onPhoneChange(e.target.value)}
            />
          </Field>
          <Field label="Email">
            <input
              type="email"
              className={inputClass}
              placeholder="contact@brand.com"
              value={email}
              onChange={(e) => onEmailChange(e.target.value)}
            />
          </Field>
        </div>
        <Field label="Packaging Preferences">
          <input
            type="text"
            className={inputClass}
            placeholder="e.g. Gold caps, velvet box lining"
            value={preferences}
            onChange={(e) => onPreferencesChange(e.target.value)}
          />
        </Field>

        <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={creatingClient}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="sm" loading={creatingClient}>
            Save &amp; Select
          </Button>
        </div>
      </form>
    </Modal>
  );
}
