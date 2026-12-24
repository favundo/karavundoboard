-- Date d'envoi du mail « Demande d'accès au catalogue produit » d'une arrivée
-- (fenêtre Logiciels). Un mail, contrairement à un ticket RT, ne se retrouve
-- pas : c'est cette date qui empêche de l'envoyer deux fois.
alter table arrivees_workflow add column if not exists catalogue_mail_at timestamptz;

notify pgrst, 'reload schema';
