/**
 * Bons de prestation (option de la caisse, désactivée par défaut) : l'accueil
 * émet un bon pour chaque prestation, depuis un rendez-vous ou au comptoir ;
 * la cliente le remet à la praticienne. Un bon est « en attente » (`open`)
 * jusqu'à son encaissement (`invoiced`, avec la facture) ou son annulation
 * (`cancelled`, avec le motif et la personne). `day` (jour civil de Douala) et
 * `seq` le numérotent dans la journée, sans trou. `request_id` rend l'émission
 * idempotente (double appui). Un bon ne se supprime jamais et ne change plus
 * une fois encaissé ou annulé, même en SQL direct : la caisse du jour et le
 * ticket de clôture le confrontent aux encaissements.
 * Les lignes gardent la désignation et la praticienne telles qu'au moment de
 * l'émission : une prestation, puis ses suppléments rattachés par
 * `parent_line_id`. Aucun prix du catalogue n'y est copié (le bon passe entre
 * les mains de la praticienne, et la facture prend le prix du jour de
 * l'encaissement) ; seul le prix saisi d'un supplément libre est gardé
 * (`libre_price`), pour le reporter à l'encaissement, jamais imprimé.
 */
export default `
CREATE TABLE service_slips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  seq INTEGER NOT NULL,
  issued_at INTEGER NOT NULL,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  client_id INTEGER NOT NULL REFERENCES clients(id),
  appointment_id INTEGER REFERENCES appointments(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'invoiced', 'cancelled')),
  invoice_id INTEGER REFERENCES invoices(id),
  cancelled_at INTEGER,
  cancelled_by INTEGER REFERENCES accounts(id),
  cancel_reason TEXT NOT NULL DEFAULT '',
  request_id TEXT NOT NULL UNIQUE,
  UNIQUE (day, seq),
  CHECK ((status = 'invoiced') = (invoice_id IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CHECK (status <> 'cancelled' OR (cancelled_by IS NOT NULL AND trim(cancel_reason) <> ''))
);
CREATE INDEX service_slips_day ON service_slips(day);
CREATE INDEX service_slips_appointment ON service_slips(appointment_id);
CREATE INDEX service_slips_invoice ON service_slips(invoice_id);

CREATE TABLE service_slip_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slip_id INTEGER NOT NULL REFERENCES service_slips(id),
  kind TEXT NOT NULL CHECK (kind IN ('service', 'product', 'libre')),
  ref_id INTEGER,
  label_fr TEXT NOT NULL,
  label_en TEXT NOT NULL DEFAULT '',
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 99),
  libre_price INTEGER CHECK (libre_price IS NULL OR libre_price >= 0),
  staff_id INTEGER,
  staff_name TEXT NOT NULL DEFAULT '',
  parent_line_id INTEGER REFERENCES service_slip_lines(id),
  CHECK ((kind = 'libre') = (ref_id IS NULL)),
  CHECK ((kind = 'libre') = (libre_price IS NOT NULL)),
  CHECK (kind = 'service' OR parent_line_id IS NOT NULL)
);
CREATE INDEX service_slip_lines_slip ON service_slip_lines(slip_id);

CREATE TRIGGER service_slips_suite BEFORE INSERT ON service_slips
WHEN NEW.seq <> 1 + (SELECT COUNT(*) FROM service_slips WHERE day = NEW.day)
BEGIN SELECT RAISE(ABORT, 'Numéro de bon hors de sa suite.'); END;
CREATE TRIGGER service_slips_reecriture BEFORE INSERT ON service_slips
WHEN EXISTS (SELECT 1 FROM service_slips WHERE id = NEW.id)
  OR EXISTS (SELECT 1 FROM service_slips WHERE request_id = NEW.request_id)
  OR EXISTS (SELECT 1 FROM service_slips WHERE day = NEW.day AND seq = NEW.seq)
BEGIN SELECT RAISE(ABORT, 'Un bon de prestation ne se réécrit pas.'); END;
CREATE TRIGGER service_slips_ouvert BEFORE INSERT ON service_slips
WHEN NEW.status <> 'open'
BEGIN SELECT RAISE(ABORT, 'Un bon de prestation s''émet en attente.'); END;
CREATE TRIGGER service_slips_regle BEFORE UPDATE ON service_slips
WHEN OLD.status <> 'open'
BEGIN SELECT RAISE(ABORT, 'Un bon encaissé ou annulé ne se modifie pas.'); END;
CREATE TRIGGER service_slips_figes BEFORE UPDATE ON service_slips
WHEN NEW.id <> OLD.id OR NEW.day <> OLD.day OR NEW.seq <> OLD.seq OR NEW.issued_at <> OLD.issued_at OR NEW.account_id <> OLD.account_id
  OR NEW.client_id <> OLD.client_id OR NEW.appointment_id IS NOT OLD.appointment_id OR NEW.request_id <> OLD.request_id
BEGIN SELECT RAISE(ABORT, 'Un bon de prestation ne se modifie pas.'); END;
CREATE TRIGGER service_slips_gardes BEFORE DELETE ON service_slips
BEGIN SELECT RAISE(ABORT, 'Un bon de prestation ne se supprime pas.'); END;

CREATE TRIGGER service_slip_lines_figees BEFORE UPDATE ON service_slip_lines
BEGIN SELECT RAISE(ABORT, 'Une ligne de bon ne se modifie pas.'); END;
CREATE TRIGGER service_slip_lines_gardees BEFORE DELETE ON service_slip_lines
BEGIN SELECT RAISE(ABORT, 'Une ligne de bon ne se supprime pas.'); END;
`;
