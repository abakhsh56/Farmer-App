-- The orders document the app writes, which the constraint never allowed.
--
-- `orders` is the farmer's own purchase ledger: the orders they placed and the
-- repayments against them, and the credit score derived from it. It has been a
-- collection of its own in the app since orders shipped, and every write to the
-- backend was refused with `client_documents_collection_check` — so the orders
-- invented on a phone never reached the account, and a replacement phone opened
-- an empty ledger.
--
-- The list below is the previous list plus `orders`, and nothing else is removed:
-- a name that older rows carry stays readable.
alter table public.client_documents
  drop constraint if exists client_documents_collection_check;

alter table public.client_documents
  add constraint client_documents_collection_check check (collection in (
    'session', 'credit', 'visits', 'insights', 'community', 'chat',
    'crops', 'media', 'preferences', 'assistant', 'ai', 'shop-credential',
    'orders'
  ));
