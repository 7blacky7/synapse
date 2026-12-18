import { Buffer } from 'node:buffer';
import { getPool } from '../db/client.js';
import { aktuellerW1bAkteur, pruefeProfilVerwalter } from './agent-profil-verwalter.js';
import { ChatEmpfaengerFehler, agentBezugAktiv, aufgeloestesSendeZiel } from './kommunikation-agent.js';
import { desktopKontoAusAufruf } from './desktop-konto.js';

export const CHAT_NACHRICHTENFOLGE_PROPERTIES = {
  nachrichten: { type: 'array', minItems: 1, maxItems: 5, items: { type: 'string' },
    description: 'send: Folge für genau einen PN-Empfänger, anstelle von content. /clear ist als erster Eintrag möglich.' },
  abstand_sekunden: { type: 'integer', minimum: 1, maximum: 120,
    description: 'send mit nachrichten: Mindestabstand von 1 bis 120 Sekunden zwischen Eingaben.' },
};

type EingereihteChatNachricht = { job_id: string; id: string; position: number; agent_id: string };

export async function sendeChatNachrichtenfolge(project: string, senderId: string, args: Record<string, unknown>) {
  const { nachrichten, abstand_sekunden: rohAbstand, recipient_id: empfaenger, content } = args;
  if (nachrichten === undefined && rohAbstand === undefined) return null;
  if (typeof empfaenger !== 'string' || !empfaenger.trim()) {
    return { success: false, error: 'folge_empfaenger_fehlt', message: 'Für nachrichten genau einen recipient_id als Text angeben.' };
  }
  if (content !== undefined) {
    return { success: false, error: 'folge_content_widerspruch', message: 'Für eine Nachrichtenfolge das Feld nachrichten verwenden.' };
  }
  const abstand = typeof rohAbstand === 'string' && /^\d+$/.test(rohAbstand.trim()) ? Number(rohAbstand) : rohAbstand;
  if (typeof abstand !== 'number' || !Number.isInteger(abstand) || abstand < 1 || abstand > 120) {
    return { success: false, error: 'folge_abstand_ungueltig', message: 'abstand_sekunden erwartet eine Ganzzahl von 1 bis 120.' };
  }
  if (!Array.isArray(nachrichten) || nachrichten.length < 1 || nachrichten.length > 5 ||
      !nachrichten.every((text, i) => typeof text === 'string' && text.trim() &&
        !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text) &&
        ((i === 0 && text === '/clear') || !/^[!/]/.test(text.trimStart()))) ||
      Buffer.byteLength(JSON.stringify(nachrichten), 'utf8') > 60 * 1024) {
    return { success: false, error: 'folge_nachrichten_ungueltig',
      message: 'nachrichten erwartet 1 bis 5 Texte. /clear ist nur als erster Eintrag erlaubt.' };
  }

  const akteur = aktuellerW1bAkteur();
  const konto = desktopKontoAusAufruf();
  if (!agentBezugAktiv() || !konto || !akteur ||
      (akteur.art !== 'user' && (akteur.art !== 'identitaet' ||
        akteur.principal.project !== project || akteur.principal.agent_id !== senderId))) {
    return { success: false, error: 'recht_fehlt' };
  }

  let ziel;
  try {
    ziel = await aufgeloestesSendeZiel(project, empfaenger.trim(), 'chat', senderId);
  } catch (error) {
    if (error instanceof ChatEmpfaengerFehler) return error.antwort();
    throw error;
  }
  if (ziel.art !== 'identity') return { success: false, error: 'folge_empfaenger_ohne_identitaet' };

  const absenderId = akteur.art === 'identitaet' ? akteur.principal.identity_id : null;
  const absenderName = akteur.art === 'user' ? 'user' : senderId;
  const rolle = akteur.art === 'identitaet' ? akteur.principal.rolle : 'user';
  if (nachrichten[0] === '/clear' && absenderId !== ziel.identity_id && akteur.art !== 'user' &&
      (rolle !== 'koordinator' || !await pruefeProfilVerwalter(akteur, project).catch(() => null))) {
    return { success: false, error: 'folge_clear_recht_fehlt', message: 'Eine andere Sitzung darf der User oder ihr Projektkoordinator leeren.' };
  }

  const { rows } = await getPool().query<EingereihteChatNachricht>(
    `WITH lauf AS (
       SELECT i.id,i.agent_id,i.account_id,l.id AS lauf_id,i.startrezept->'cc_send' AS cc
       FROM agent_identitaeten i
       JOIN agent_identitaet_laeufe l ON l.identity_id=i.id AND l.status='aktiv'
       WHERE i.project=$1 AND i.id=$2 AND i.account_id=$3 AND i.status='aktiv'
     ), nativ AS (
       SELECT s.host,s.sitzungs_id,s.pid,s.boot,s.prozess_start
       FROM lauf l JOIN cli_sitzungen s ON s.lauf_id=l.lauf_id AND s.account_id=l.account_id
       WHERE s.gueltig_bis>NOW()
     ), weckweg AS (
       SELECT l.*,n.host,jsonb_build_object('cc_send_sitzung',jsonb_build_object(
         'sitzungs_id',n.sitzungs_id,'pid',n.pid,'boot',n.boot,'prozess_start',n.prozess_start)) AS bindung
       FROM lauf l CROSS JOIN nativ n
       WHERE (SELECT count(*) FROM lauf)=1 AND (SELECT count(*) FROM nativ)=1
       UNION ALL
       SELECT l.*,l.cc->>'host',jsonb_build_object(
         'cc_send_pid',l.cc->'pid','cc_send_registriert_am',l.cc->>'am')
       FROM lauf l WHERE (SELECT count(*) FROM lauf)=1 AND NOT EXISTS (SELECT 1 FROM nativ)
         AND l.cc->>'lauf_id'=l.lauf_id AND jsonb_typeof(l.cc->'pid')='number'
         AND l.cc->>'pid' ~ '^[0-9]{1,10}$' AND l.cc->>'host' ~ '^[A-Za-z0-9._-]{1,128}$'
         AND l.cc->>'am' IS NOT NULL
     ), job AS (
       INSERT INTO specialist_jobs(project,action,args,target_identity_id,desktop_konto_id,actor_identity_id)
       SELECT $1,'zustellen',jsonb_build_object('project',$1::text,'name',w.agent_id,'identity_id',w.id,
         'target_hostname',w.host,'cc_send_lauf_id',w.lauf_id,'cc_send_chat_folge',true,
         'cc_send_folge',jsonb_build_object('folge',$4::jsonb,'abstand_sekunden',$5::int)) || w.bindung,
         w.id,w.account_id,$6
       FROM weckweg w
       RETURNING id,target_identity_id
     ), pn AS (
       INSERT INTO chat_messages(project,sender_id,recipient_id,content,timestamp,sender_identity_id,recipient_identity_id)
       SELECT $1,$7,w.agent_id,n.text,NOW(),$6,w.id
       FROM job j JOIN weckweg w ON w.id=j.target_identity_id
       CROSS JOIN jsonb_array_elements_text($4::jsonb) WITH ORDINALITY AS n(text,position)
       ORDER BY n.position
       RETURNING id,content,timestamp,recipient_id
     ), nummeriert AS (
       SELECT pn.*,row_number() OVER (ORDER BY id)::int AS position FROM pn
     ), ledger AS (
       INSERT INTO agent_zustellungen(identity_id,weg,message_id,zustellung,naechster_versuch,letzter_grund,job_id)
       SELECT j.target_identity_id,'chat',n.id,
         jsonb_build_object('weg','chat','message_id',n.id,'inhalt',n.content,'gesendet_am',n.timestamp,
           'folgen_index',n.position,'absender',jsonb_build_object('agent_id',$7::text,'identity_id',$6::text,'rolle',$8::text,'project',$1::text),
           'empfaenger',jsonb_build_object('agent_id',n.recipient_id,'identity_id',j.target_identity_id)),
         'infinity','folge_ausstehend',j.id::text
       FROM nummeriert n CROSS JOIN job j
     )
     SELECT j.id::text AS job_id,n.id::text,n.position,n.recipient_id AS agent_id
     FROM nummeriert n CROSS JOIN job j ORDER BY n.position`,
    [project, ziel.identity_id, konto, JSON.stringify(nachrichten), abstand, absenderId, absenderName, rolle],
  );
  if (!rows.length) return { success: false, error: 'folge_weckweg_unbestaetigt' };
  return { success: true, status: 'angenommen', job_id: rows[0].job_id,
    nachrichten: rows.map((r: EingereihteChatNachricht) => ({ id: Number(r.id), position: r.position,
      zustellung: { empfaenger: r.agent_id, zugestellt: false, weg: 'cc_send', grund: 'folge_ausstehend' } })) };
}
