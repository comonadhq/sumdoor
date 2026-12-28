-- stack lane: b
-- Context: Ledger · Block: B11/S1 · Band: 18–19

insert into public.import_presets (slug, mapping, signage, date_format, decimal_separator, target) values
  ('monzo', '{
    "header": ["Transaction ID", "Date", "Time", "Type", "Name", "Emoji", "Category", "Amount", "Currency", "Local amount", "Local currency", "Notes and #tags", "Address", "Receipt", "Description", "Category split", "Money Out", "Money In"],
    "date": "Date", "description": "Description", "counterparty": "Name",
    "amount": "Amount", "currency": "Currency",
    "original_amount": "Local amount", "original_currency": "Local currency"
  }', 'outflow_negative', 'dmy', 'point', 'transactions'),
  ('starling', '{
    "header": ["Date", "Counter Party", "Reference", "Type", "Amount (GBP)", "Balance (GBP)", "Spending Category", "Notes"],
    "date": "Date", "description": "Reference", "counterparty": "Counter Party",
    "amount": "Amount (GBP)", "balance": "Balance (GBP)", "currency_code": "GBP"
  }', 'outflow_negative', 'dmy', 'point', 'transactions'),
  ('barclays', '{
    "header": ["Number", "Date", "Account", "Amount", "Subcategory", "Memo"],
    "date": "Date", "description": "Memo", "amount": "Amount", "currency_code": "GBP"
  }', 'outflow_negative', 'dmy', 'point', 'transactions'),
  ('amex-uk', '{
    "header": ["Date", "Description", "Card Member", "Account #", "Amount"],
    "date": "Date", "description": "Description", "amount": "Amount", "currency_code": "GBP"
  }', 'outflow_positive', 'dmy', 'point', 'transactions'),
  ('revolut', '{
    "header": ["Type", "Product", "Started Date", "Completed Date", "Description", "Amount", "Fee", "Currency", "State", "Balance"],
    "date": "Completed Date", "description": "Description", "amount": "Amount", "fee": "Fee",
    "currency": "Currency", "balance": "Balance", "state": "State", "state_completed": ["COMPLETED"]
  }', 'outflow_negative', 'ymd', 'point', 'transactions'),
  ('wise', '{
    "header": ["TransferWise ID", "Date", "Amount", "Currency", "Description", "Payment Reference", "Running Balance", "Exchange From", "Exchange To", "Exchange Rate", "Payer Name", "Payee Name", "Payee Account Number", "Merchant", "Card Last Four Digits", "Card Holder Full Name", "Attachment", "Note", "Total fees"],
    "date": "Date", "description": "Description", "amount": "Amount",
    "currency": "Currency", "balance": "Running Balance", "fee": "Total fees"
  }', 'outflow_negative', 'dmy', 'point', 'transactions'),
  ('n26', '{
    "header": ["Date", "Payee", "Account number", "Transaction type", "Payment reference", "Amount (EUR)", "Amount (Foreign Currency)", "Type Foreign Currency", "Exchange Rate"],
    "date": "Date", "description": "Payment reference", "counterparty": "Payee",
    "amount": "Amount (EUR)", "currency_code": "EUR",
    "original_amount": "Amount (Foreign Currency)", "original_currency": "Type Foreign Currency"
  }', 'outflow_negative', 'ymd', 'comma', 'transactions'),
  ('chase', '{
    "header": ["Transaction Date", "Post Date", "Description", "Category", "Type", "Amount", "Memo"],
    "date": "Post Date", "description": "Description", "amount": "Amount", "currency_code": "USD"
  }', 'outflow_negative', 'mdy', 'point', 'transactions');
