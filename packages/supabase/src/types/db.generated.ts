export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      account_balances_daily: {
        Row: {
          account_id: string
          balance_minor: number
          currency: string
          date: string
          holdings_minor: number | null
          source: string
          space_id: string
        }
        Insert: {
          account_id: string
          balance_minor: number
          currency: string
          date: string
          holdings_minor?: number | null
          source: string
          space_id: string
        }
        Update: {
          account_id?: string
          balance_minor?: number
          currency?: string
          date?: string
          holdings_minor?: number | null
          source?: string
          space_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "account_balances_daily_account_fkey"
            columns: ["space_id", "account_id", "currency"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["space_id", "id", "currency"]
          },
          {
            foreignKeyName: "account_balances_daily_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "account_balances_daily_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      account_kind_labels: {
        Row: {
          country_code: string
          kind: string
          labels: Json
        }
        Insert: {
          country_code: string
          kind: string
          labels: Json
        }
        Update: {
          country_code?: string
          kind?: string
          labels?: Json
        }
        Relationships: [
          {
            foreignKeyName: "account_kind_labels_country_code_fkey"
            columns: ["country_code"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      account_wrappers: {
        Row: {
          allowance_group: string | null
          available_from: string | null
          available_to: string | null
          code: string
          country_code: string
          kind: string
          labels: Json
          liquidity: string
          net_worth_group: string
          provider_subtypes: Json
          tax: Json
        }
        Insert: {
          allowance_group?: string | null
          available_from?: string | null
          available_to?: string | null
          code: string
          country_code: string
          kind: string
          labels: Json
          liquidity: string
          net_worth_group: string
          provider_subtypes?: Json
          tax: Json
        }
        Update: {
          allowance_group?: string | null
          available_from?: string | null
          available_to?: string | null
          code?: string
          country_code?: string
          kind?: string
          labels?: Json
          liquidity?: string
          net_worth_group?: string
          provider_subtypes?: Json
          tax?: Json
        }
        Relationships: [
          {
            foreignKeyName: "account_wrappers_country_code_fkey"
            columns: ["country_code"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      accounts: {
        Row: {
          available_minor: number | null
          classification: string
          connection_id: string | null
          cost_basis_method: string | null
          credit_limit_minor: number | null
          currency: string
          current_minor: number | null
          enabled: boolean
          history_complete_from: string | null
          id: string
          kind: string
          manual: boolean
          mask: string | null
          name: string
          opened_at: string | null
          persistent_account_id: string | null
          provider_account_id: string | null
          space_id: string
          sync_from_date: string | null
          wallet_id: string | null
          wrapper_code: string | null
        }
        Insert: {
          available_minor?: number | null
          classification: string
          connection_id?: string | null
          cost_basis_method?: string | null
          credit_limit_minor?: number | null
          currency: string
          current_minor?: number | null
          enabled?: boolean
          history_complete_from?: string | null
          id?: string
          kind: string
          manual?: boolean
          mask?: string | null
          name: string
          opened_at?: string | null
          persistent_account_id?: string | null
          provider_account_id?: string | null
          space_id: string
          sync_from_date?: string | null
          wallet_id?: string | null
          wrapper_code?: string | null
        }
        Update: {
          available_minor?: number | null
          classification?: string
          connection_id?: string | null
          cost_basis_method?: string | null
          credit_limit_minor?: number | null
          currency?: string
          current_minor?: number | null
          enabled?: boolean
          history_complete_from?: string | null
          id?: string
          kind?: string
          manual?: boolean
          mask?: string | null
          name?: string
          opened_at?: string | null
          persistent_account_id?: string | null
          provider_account_id?: string | null
          space_id?: string
          sync_from_date?: string | null
          wallet_id?: string | null
          wrapper_code?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "accounts_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "accounts_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "accounts_wallet_fkey"
            columns: ["space_id", "wallet_id"]
            isOneToOne: false
            referencedRelation: "wallets"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "accounts_wrapper_code_fkey"
            columns: ["wrapper_code"]
            isOneToOne: false
            referencedRelation: "account_wrappers"
            referencedColumns: ["code"]
          },
        ]
      }
      activities: {
        Row: {
          actor_id: string | null
          actor_kind: string
          band: string
          correlation_id: string
          created_at: string
          dedup_key: string
          door: string | null
          group_id: string | null
          id: string
          payload: Json
          priority: number
          space_id: string
          status: string | null
          type: string
          undo: Json | null
          user_id: string | null
        }
        Insert: {
          actor_id?: string | null
          actor_kind: string
          band: string
          correlation_id: string
          created_at?: string
          dedup_key: string
          door?: string | null
          group_id?: string | null
          id?: string
          payload?: Json
          priority: number
          space_id: string
          status?: string | null
          type: string
          undo?: Json | null
          user_id?: string | null
        }
        Update: {
          actor_id?: string | null
          actor_kind?: string
          band?: string
          correlation_id?: string
          created_at?: string
          dedup_key?: string
          door?: string | null
          group_id?: string | null
          id?: string
          payload?: Json
          priority?: number
          space_id?: string
          status?: string | null
          type?: string
          undo?: Json | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "activities_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "activities_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      activity_undo_receipts: {
        Row: {
          activity_id: string
          space_id: string
        }
        Insert: {
          activity_id: string
          space_id: string
        }
        Update: {
          activity_id?: string
          space_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "activity_undo_receipts_space_id_activity_id_fkey"
            columns: ["space_id", "activity_id"]
            isOneToOne: true
            referencedRelation: "activities"
            referencedColumns: ["space_id", "id"]
          },
        ]
      }
      attachments: {
        Row: {
          extracted: Json | null
          id: string
          inbox_item_id: string | null
          kind: string
          line_items: Json | null
          path: string
          space_id: string
          transaction_id: string
        }
        Insert: {
          extracted?: Json | null
          id?: string
          inbox_item_id?: string | null
          kind: string
          line_items?: Json | null
          path: string
          space_id: string
          transaction_id: string
        }
        Update: {
          extracted?: Json | null
          id?: string
          inbox_item_id?: string | null
          kind?: string
          line_items?: Json | null
          path?: string
          space_id?: string
          transaction_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "attachments_inbox_item_fkey"
            columns: ["space_id", "inbox_item_id"]
            isOneToOne: false
            referencedRelation: "inbox_items"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "attachments_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "attachments_transaction_fkey"
            columns: ["space_id", "transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["space_id", "id"]
          },
        ]
      }
      base_currency_runs: {
        Row: {
          finished_at: string | null
          from_currency: string
          id: string
          progressed_at: string
          rows_recomputed: number
          rows_total: number
          space_id: string
          started_at: string
          status: string
          to_currency: string
        }
        Insert: {
          finished_at?: string | null
          from_currency: string
          id?: string
          progressed_at?: string
          rows_recomputed?: number
          rows_total?: number
          space_id: string
          started_at?: string
          status?: string
          to_currency: string
        }
        Update: {
          finished_at?: string | null
          from_currency?: string
          id?: string
          progressed_at?: string
          rows_recomputed?: number
          rows_total?: number
          space_id?: string
          started_at?: string
          status?: string
          to_currency?: string
        }
        Relationships: [
          {
            foreignKeyName: "base_currency_runs_from_currency_fkey"
            columns: ["from_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "base_currency_runs_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "base_currency_runs_to_currency_fkey"
            columns: ["to_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      bill_occurrences: {
        Row: {
          cadence: string | null
          currency: string | null
          expected_date: string
          expected_minor: number | null
          id: string
          inbox_item_id: string | null
          override_amount_minor: number | null
          series_id: string | null
          source: string
          space_id: string
          status: string
          target_account_id: string | null
          transaction_id: string | null
        }
        Insert: {
          cadence?: string | null
          currency?: string | null
          expected_date: string
          expected_minor?: number | null
          id?: string
          inbox_item_id?: string | null
          override_amount_minor?: number | null
          series_id?: string | null
          source: string
          space_id: string
          status?: string
          target_account_id?: string | null
          transaction_id?: string | null
        }
        Update: {
          cadence?: string | null
          currency?: string | null
          expected_date?: string
          expected_minor?: number | null
          id?: string
          inbox_item_id?: string | null
          override_amount_minor?: number | null
          series_id?: string | null
          source?: string
          space_id?: string
          status?: string
          target_account_id?: string | null
          transaction_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "bill_occurrences_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "bill_occurrences_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bill_occurrences_space_id_inbox_item_id_fkey"
            columns: ["space_id", "inbox_item_id"]
            isOneToOne: true
            referencedRelation: "inbox_items"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "bill_occurrences_space_id_series_id_fkey"
            columns: ["space_id", "series_id"]
            isOneToOne: false
            referencedRelation: "recurring_series"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "bill_occurrences_space_id_target_account_id_fkey"
            columns: ["space_id", "target_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "bill_occurrences_space_id_transaction_id_fkey"
            columns: ["space_id", "transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["space_id", "id"]
          },
        ]
      }
      categories: {
        Row: {
          amount_agnostic: boolean
          cadence_hint: Json | null
          colour: string | null
          country_codes: string[]
          flow_type_default: string | null
          icon: string | null
          id: string
          labels: Json | null
          name: string | null
          parent_id: string | null
          payee_hints: string[]
          slug: string
          space_id: string | null
          system: boolean
        }
        Insert: {
          amount_agnostic?: boolean
          cadence_hint?: Json | null
          colour?: string | null
          country_codes?: string[]
          flow_type_default?: string | null
          icon?: string | null
          id?: string
          labels?: Json | null
          name?: string | null
          parent_id?: string | null
          payee_hints?: string[]
          slug: string
          space_id?: string | null
          system?: boolean
        }
        Update: {
          amount_agnostic?: boolean
          cadence_hint?: Json | null
          colour?: string | null
          country_codes?: string[]
          flow_type_default?: string | null
          icon?: string | null
          id?: string
          labels?: Json | null
          name?: string | null
          parent_id?: string | null
          payee_hints?: string[]
          slug?: string
          space_id?: string | null
          system?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "categories_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "categories_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      category_mappings: {
        Row: {
          category_id: string
          country: string | null
          id: string
          match: string
          provider: string
          provider_code: string
        }
        Insert: {
          category_id: string
          country?: string | null
          id?: string
          match: string
          provider: string
          provider_code: string
        }
        Update: {
          category_id?: string
          country?: string | null
          id?: string
          match?: string
          provider?: string
          provider_code?: string
        }
        Relationships: [
          {
            foreignKeyName: "category_mappings_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "category_mappings_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      countries: {
        Row: {
          code: string
        }
        Insert: {
          code: string
        }
        Update: {
          code?: string
        }
        Relationships: []
      }
      country_profiles: {
        Row: {
          code: string
          currency_default: string
          locale_default: string
          tax_year_start: Json
          timezone_default: string
        }
        Insert: {
          code: string
          currency_default: string
          locale_default: string
          tax_year_start: Json
          timezone_default: string
        }
        Update: {
          code?: string
          currency_default?: string
          locale_default?: string
          tax_year_start?: Json
          timezone_default?: string
        }
        Relationships: [
          {
            foreignKeyName: "country_profiles_code_fkey"
            columns: ["code"]
            isOneToOne: true
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "country_profiles_currency_default_fkey"
            columns: ["currency_default"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      currencies: {
        Row: {
          code: string
          exponent: number
          is_iso: boolean
          name: string
          symbol: string | null
        }
        Insert: {
          code: string
          exponent: number
          is_iso: boolean
          name: string
          symbol?: string | null
        }
        Update: {
          code?: string
          exponent?: number
          is_iso?: boolean
          name?: string
          symbol?: string | null
        }
        Relationships: []
      }
      duplicate_candidates: {
        Row: {
          a_id: string
          b_id: string
          created_at: string
          evidence: Json
          id: string
          score: number
          space_id: string
          status: string
          tier: number
          updated_at: string
        }
        Insert: {
          a_id: string
          b_id: string
          created_at?: string
          evidence: Json
          id?: string
          score: number
          space_id: string
          status?: string
          tier: number
          updated_at?: string
        }
        Update: {
          a_id?: string
          b_id?: string
          created_at?: string
          evidence?: Json
          id?: string
          score?: number
          space_id?: string
          status?: string
          tier?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "duplicate_candidates_space_id_a_id_fkey"
            columns: ["space_id", "a_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "duplicate_candidates_space_id_b_id_fkey"
            columns: ["space_id", "b_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "duplicate_candidates_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      exports: {
        Row: {
          completed_at: string | null
          created_at: string
          delimiter: string
          id: string
          kind: string
          path: string | null
          row_count: number | null
          space_id: string
          status: string
          transaction_ids: string[] | null
        }
        Insert: {
          completed_at?: string | null
          created_at?: string
          delimiter: string
          id?: string
          kind: string
          path?: string | null
          row_count?: number | null
          space_id: string
          status?: string
          transaction_ids?: string[] | null
        }
        Update: {
          completed_at?: string | null
          created_at?: string
          delimiter?: string
          id?: string
          kind?: string
          path?: string | null
          row_count?: number | null
          space_id?: string
          status?: string
          transaction_ids?: string[] | null
        }
        Relationships: [
          {
            foreignKeyName: "exports_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      fx_rates: {
        Row: {
          base: string
          date: string
          provider: string
          quote: string
          rate: number
        }
        Insert: {
          base: string
          date: string
          provider: string
          quote: string
          rate: number
        }
        Update: {
          base?: string
          date?: string
          provider?: string
          quote?: string
          rate?: number
        }
        Relationships: [
          {
            foreignKeyName: "fx_rates_base_fkey"
            columns: ["base"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "fx_rates_quote_fkey"
            columns: ["quote"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      import_batches: {
        Row: {
          account_id: string
          created_at: string
          file_path: string | null
          file_sha256: string
          id: string
          invalid_rows: Json
          mapping: Json
          row_count: number
          signage: string
          source: string
          space_id: string
          started_at: string | null
          status: string
          superseded_from_date: string | null
          undone_at: string | null
        }
        Insert: {
          account_id: string
          created_at?: string
          file_path?: string | null
          file_sha256: string
          id?: string
          invalid_rows?: Json
          mapping?: Json
          row_count?: number
          signage: string
          source: string
          space_id: string
          started_at?: string | null
          status: string
          superseded_from_date?: string | null
          undone_at?: string | null
        }
        Update: {
          account_id?: string
          created_at?: string
          file_path?: string | null
          file_sha256?: string
          id?: string
          invalid_rows?: Json
          mapping?: Json
          row_count?: number
          signage?: string
          source?: string
          space_id?: string
          started_at?: string | null
          status?: string
          superseded_from_date?: string | null
          undone_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "import_batches_account_fkey"
            columns: ["space_id", "account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "import_batches_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      import_presets: {
        Row: {
          date_format: string
          decimal_separator: string
          mapping: Json
          signage: string
          slug: string
          target: string
        }
        Insert: {
          date_format: string
          decimal_separator: string
          mapping: Json
          signage: string
          slug: string
          target?: string
        }
        Update: {
          date_format?: string
          decimal_separator?: string
          mapping?: Json
          signage?: string
          slug?: string
          target?: string
        }
        Relationships: []
      }
      inbox_blocklist: {
        Row: {
          id: string
          reason: string | null
          sender_pattern: string
          space_id: string
        }
        Insert: {
          id?: string
          reason?: string | null
          sender_pattern: string
          space_id: string
        }
        Update: {
          id?: string
          reason?: string | null
          sender_pattern?: string
          space_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "inbox_blocklist_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      inbox_items: {
        Row: {
          amount_minor: number | null
          auth_verdict: Json | null
          currency: string | null
          date: string | null
          due_date: string | null
          extracted: Json | null
          file_paths: string[]
          id: string
          line_items: Json | null
          merchant_guess: string | null
          message_id: string | null
          product_names: string | null
          received_at: string
          sender: string | null
          source: string
          space_id: string
          status: string
          subject: string | null
          type: string | null
        }
        Insert: {
          amount_minor?: number | null
          auth_verdict?: Json | null
          currency?: string | null
          date?: string | null
          due_date?: string | null
          extracted?: Json | null
          file_paths: string[]
          id?: string
          line_items?: Json | null
          merchant_guess?: string | null
          message_id?: string | null
          product_names?: string | null
          received_at?: string
          sender?: string | null
          source: string
          space_id: string
          status?: string
          subject?: string | null
          type?: string | null
        }
        Update: {
          amount_minor?: number | null
          auth_verdict?: Json | null
          currency?: string | null
          date?: string | null
          due_date?: string | null
          extracted?: Json | null
          file_paths?: string[]
          id?: string
          line_items?: Json | null
          merchant_guess?: string | null
          message_id?: string | null
          product_names?: string | null
          received_at?: string
          sender?: string | null
          source?: string
          space_id?: string
          status?: string
          subject?: string | null
          type?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "inbox_items_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "inbox_items_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      match_suggestions: {
        Row: {
          amount_score: number
          confidence: number
          currency_score: number
          date_score: number
          decided_at: string | null
          evidence: Json
          id: string
          inbox_item_id: string
          match_type: string
          name_score: number
          space_id: string
          status: string
          transaction_id: string
        }
        Insert: {
          amount_score: number
          confidence: number
          currency_score: number
          date_score: number
          decided_at?: string | null
          evidence: Json
          id?: string
          inbox_item_id: string
          match_type: string
          name_score: number
          space_id: string
          status?: string
          transaction_id: string
        }
        Update: {
          amount_score?: number
          confidence?: number
          currency_score?: number
          date_score?: number
          decided_at?: string | null
          evidence?: Json
          id?: string
          inbox_item_id?: string
          match_type?: string
          name_score?: number
          space_id?: string
          status?: string
          transaction_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "match_suggestions_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "match_suggestions_space_id_inbox_item_id_fkey"
            columns: ["space_id", "inbox_item_id"]
            isOneToOne: false
            referencedRelation: "inbox_items"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "match_suggestions_space_id_transaction_id_fkey"
            columns: ["space_id", "transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["space_id", "id"]
          },
        ]
      }
      merchant_aliases: {
        Row: {
          country: string | null
          id: string
          kind: string
          merchant_id: string
          pattern: string
          provider: string | null
          scope: string
          space_id: string | null
          status: string
          weight: number
        }
        Insert: {
          country?: string | null
          id?: string
          kind: string
          merchant_id: string
          pattern: string
          provider?: string | null
          scope: string
          space_id?: string | null
          status?: string
          weight: number
        }
        Update: {
          country?: string | null
          id?: string
          kind?: string
          merchant_id?: string
          pattern?: string
          provider?: string | null
          scope?: string
          space_id?: string | null
          status?: string
          weight?: number
        }
        Relationships: [
          {
            foreignKeyName: "merchant_aliases_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "merchant_aliases_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "merchant_aliases_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      merchant_submissions: {
        Row: {
          country: string | null
          created_at: string
          decided_at: string | null
          decision_note: string | null
          dedup_hits: Json | null
          descriptor: string | null
          domain: string | null
          evidence: string | null
          id: string
          kind: string
          merchant_id: string | null
          proposed_name: string
          space_id: string
          status: string
        }
        Insert: {
          country?: string | null
          created_at?: string
          decided_at?: string | null
          decision_note?: string | null
          dedup_hits?: Json | null
          descriptor?: string | null
          domain?: string | null
          evidence?: string | null
          id?: string
          kind: string
          merchant_id?: string | null
          proposed_name: string
          space_id: string
          status?: string
        }
        Update: {
          country?: string | null
          created_at?: string
          decided_at?: string | null
          decision_note?: string | null
          dedup_hits?: Json | null
          descriptor?: string | null
          domain?: string | null
          evidence?: string | null
          id?: string
          kind?: string
          merchant_id?: string | null
          proposed_name?: string
          space_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "merchant_submissions_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "merchant_submissions_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "merchant_submissions_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      merchants: {
        Row: {
          canonical_name: string
          country_codes: string[]
          created_at: string
          default_category_id: string | null
          domain: string | null
          id: string
          logo_etag: string | null
          logo_path: string | null
          logo_source: string | null
          mcc: string[]
          merged_into: string | null
          nsi_id: string | null
          slug: string
          status: string
          takedown: boolean
          updated_at: string
          wikidata_id: string | null
        }
        Insert: {
          canonical_name: string
          country_codes?: string[]
          created_at?: string
          default_category_id?: string | null
          domain?: string | null
          id?: string
          logo_etag?: string | null
          logo_path?: string | null
          logo_source?: string | null
          mcc?: string[]
          merged_into?: string | null
          nsi_id?: string | null
          slug: string
          status: string
          takedown?: boolean
          updated_at?: string
          wikidata_id?: string | null
        }
        Update: {
          canonical_name?: string
          country_codes?: string[]
          created_at?: string
          default_category_id?: string | null
          domain?: string | null
          id?: string
          logo_etag?: string | null
          logo_path?: string | null
          logo_source?: string | null
          mcc?: string[]
          merged_into?: string | null
          nsi_id?: string | null
          slug?: string
          status?: string
          takedown?: boolean
          updated_at?: string
          wikidata_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "merchants_default_category_id_fkey"
            columns: ["default_category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "merchants_merged_into_fkey"
            columns: ["merged_into"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_deliveries: {
        Row: {
          activity_id: string | null
          attempts: number
          channel: string
          combine_key: string | null
          combined_into_id: string | null
          created_at: string
          detail: string
          finished_at: string | null
          first_attempt_at: string | null
          id: string
          link_key_version: number | null
          provider_message_id: string | null
          reason: string | null
          scheduled_for: string
          sent_at: string | null
          space_id: string
          status: string
        }
        Insert: {
          activity_id?: string | null
          attempts?: number
          channel: string
          combine_key?: string | null
          combined_into_id?: string | null
          created_at?: string
          detail?: string
          finished_at?: string | null
          first_attempt_at?: string | null
          id?: string
          link_key_version?: number | null
          provider_message_id?: string | null
          reason?: string | null
          scheduled_for?: string
          sent_at?: string | null
          space_id: string
          status: string
        }
        Update: {
          activity_id?: string | null
          attempts?: number
          channel?: string
          combine_key?: string | null
          combined_into_id?: string | null
          created_at?: string
          detail?: string
          finished_at?: string | null
          first_attempt_at?: string | null
          id?: string
          link_key_version?: number | null
          provider_message_id?: string | null
          reason?: string | null
          scheduled_for?: string
          sent_at?: string | null
          space_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_deliveries_space_id_activity_id_fkey"
            columns: ["space_id", "activity_id"]
            isOneToOne: false
            referencedRelation: "activities"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "notification_deliveries_space_id_channel_combined_into_id_fkey"
            columns: ["space_id", "channel", "combined_into_id"]
            isOneToOne: false
            referencedRelation: "notification_deliveries"
            referencedColumns: ["space_id", "channel", "id"]
          },
          {
            foreignKeyName: "notification_deliveries_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_settings: {
        Row: {
          channel: string
          enabled: boolean
          space_id: string
          type: string
        }
        Insert: {
          channel: string
          enabled: boolean
          space_id: string
          type: string
        }
        Update: {
          channel?: string
          enabled?: boolean
          space_id?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_settings_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      reconciliations: {
        Row: {
          account_id: string
          complete_from: string | null
          currency: string
          difference_minor: number | null
          id: string
          inbox_item_id: string | null
          ledger_balance_minor: number | null
          reason: string | null
          request_key: string
          space_id: string
          statement_balance_minor: number
          statement_date: string
          status: string
        }
        Insert: {
          account_id: string
          complete_from?: string | null
          currency: string
          difference_minor?: number | null
          id?: string
          inbox_item_id?: string | null
          ledger_balance_minor?: number | null
          reason?: string | null
          request_key: string
          space_id: string
          statement_balance_minor: number
          statement_date: string
          status: string
        }
        Update: {
          account_id?: string
          complete_from?: string | null
          currency?: string
          difference_minor?: number | null
          id?: string
          inbox_item_id?: string | null
          ledger_balance_minor?: number | null
          reason?: string | null
          request_key?: string
          space_id?: string
          statement_balance_minor?: number
          statement_date?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "reconciliations_space_id_account_id_currency_fkey"
            columns: ["space_id", "account_id", "currency"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["space_id", "id", "currency"]
          },
          {
            foreignKeyName: "reconciliations_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reconciliations_space_id_inbox_item_id_fkey"
            columns: ["space_id", "inbox_item_id"]
            isOneToOne: false
            referencedRelation: "inbox_items"
            referencedColumns: ["space_id", "id"]
          },
        ]
      }
      recurring_events: {
        Row: {
          at: string
          id: string
          kind: string
          payload: Json
          series_id: string
          space_id: string
        }
        Insert: {
          at: string
          id?: string
          kind: string
          payload: Json
          series_id: string
          space_id: string
        }
        Update: {
          at?: string
          id?: string
          kind?: string
          payload?: Json
          series_id?: string
          space_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "recurring_events_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recurring_events_space_id_series_id_fkey"
            columns: ["space_id", "series_id"]
            isOneToOne: false
            referencedRelation: "recurring_series"
            referencedColumns: ["space_id", "id"]
          },
        ]
      }
      recurring_rejections: {
        Row: {
          account_id: string | null
          at: string
          currency: string
          direction: string
          evidence_ids: string[]
          id: string
          match_rule: Json
          member_transaction_ids: string[]
          merchant_id: string | null
          rejection_key: Json | null
          space_id: string
          target_account_id: string | null
        }
        Insert: {
          account_id?: string | null
          at?: string
          currency: string
          direction: string
          evidence_ids: string[]
          id?: string
          match_rule: Json
          member_transaction_ids: string[]
          merchant_id?: string | null
          rejection_key?: Json | null
          space_id: string
          target_account_id?: string | null
        }
        Update: {
          account_id?: string | null
          at?: string
          currency?: string
          direction?: string
          evidence_ids?: string[]
          id?: string
          match_rule?: Json
          member_transaction_ids?: string[]
          merchant_id?: string | null
          rejection_key?: Json | null
          space_id?: string
          target_account_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "recurring_rejections_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "recurring_rejections_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recurring_rejections_space_id_account_id_fkey"
            columns: ["space_id", "account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "recurring_rejections_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recurring_rejections_space_id_target_account_id_fkey"
            columns: ["space_id", "target_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["space_id", "id"]
          },
        ]
      }
      recurring_series: {
        Row: {
          account_id: string | null
          amount_agnostic: boolean
          amount_cluster_id: string
          cadence: string
          currency: string
          day_rule: Json
          direction: string
          evidence_ids: string[]
          expected_minor: number
          expected_tolerance_pct: number
          flow_type_override: string | null
          id: string
          importance: string
          last_seen: string | null
          match_rule: Json
          member_transaction_ids: string[]
          membership_tolerance_pct: number
          merchant_id: string | null
          name_key: string | null
          next_expected: string | null
          primary_account_id: string
          provider_stream_id: string | null
          source: string
          space_id: string
          status: string
          target_account_id: string | null
          user_confirmed: boolean
        }
        Insert: {
          account_id?: string | null
          amount_agnostic?: boolean
          amount_cluster_id: string
          cadence: string
          currency: string
          day_rule: Json
          direction: string
          evidence_ids: string[]
          expected_minor: number
          expected_tolerance_pct: number
          flow_type_override?: string | null
          id?: string
          importance?: string
          last_seen?: string | null
          match_rule: Json
          member_transaction_ids: string[]
          membership_tolerance_pct?: number
          merchant_id?: string | null
          name_key?: string | null
          next_expected?: string | null
          primary_account_id: string
          provider_stream_id?: string | null
          source?: string
          space_id: string
          status: string
          target_account_id?: string | null
          user_confirmed?: boolean
        }
        Update: {
          account_id?: string | null
          amount_agnostic?: boolean
          amount_cluster_id?: string
          cadence?: string
          currency?: string
          day_rule?: Json
          direction?: string
          evidence_ids?: string[]
          expected_minor?: number
          expected_tolerance_pct?: number
          flow_type_override?: string | null
          id?: string
          importance?: string
          last_seen?: string | null
          match_rule?: Json
          member_transaction_ids?: string[]
          membership_tolerance_pct?: number
          merchant_id?: string | null
          name_key?: string | null
          next_expected?: string | null
          primary_account_id?: string
          provider_stream_id?: string | null
          source?: string
          space_id?: string
          status?: string
          target_account_id?: string | null
          user_confirmed?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "recurring_series_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "recurring_series_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recurring_series_space_id_account_id_fkey"
            columns: ["space_id", "account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "recurring_series_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recurring_series_space_id_primary_account_id_fkey"
            columns: ["space_id", "primary_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "recurring_series_space_id_target_account_id_fkey"
            columns: ["space_id", "target_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["space_id", "id"]
          },
        ]
      }
      rejected_transfers: {
        Row: {
          a_id: string
          at: string
          b_id: string
          id: string
          reason: string | null
          space_id: string
        }
        Insert: {
          a_id: string
          at?: string
          b_id: string
          id?: string
          reason?: string | null
          space_id: string
        }
        Update: {
          a_id?: string
          at?: string
          b_id?: string
          id?: string
          reason?: string | null
          space_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "rejected_transfers_space_id_a_id_fkey"
            columns: ["space_id", "a_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "rejected_transfers_space_id_b_id_fkey"
            columns: ["space_id", "b_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "rejected_transfers_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      rollups_monthly: {
        Row: {
          basis: string
          category_id: string | null
          count: number
          currency: string
          expense_minor: number
          flow_type: string
          import_batch_id: string | null
          income_minor: number
          merchant_id: string | null
          month: string
          source_revision: string
          space_id: string
        }
        Insert: {
          basis: string
          category_id?: string | null
          count: number
          currency: string
          expense_minor: number
          flow_type: string
          import_batch_id?: string | null
          income_minor: number
          merchant_id?: string | null
          month: string
          source_revision: string
          space_id: string
        }
        Update: {
          basis?: string
          category_id?: string | null
          count?: number
          currency?: string
          expense_minor?: number
          flow_type?: string
          import_batch_id?: string | null
          income_minor?: number
          merchant_id?: string | null
          month?: string
          source_revision?: string
          space_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "rollups_monthly_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "rollups_monthly_import_batch_fkey"
            columns: ["space_id", "import_batch_id"]
            isOneToOne: false
            referencedRelation: "import_batches"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "rollups_monthly_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      rule_runs: {
        Row: {
          action_codes: string[]
          affected_count: number
          applied_ids: string[]
          at: string
          created_at: string
          failure_code: string | null
          id: string
          mutation_id: string
          preview_revision: string
          request_hash: string
          rule_id: string
          skipped: Json
          space_id: string
          status: string
          target_ids: string[]
          undo: Json | null
          updated_at: string
        }
        Insert: {
          action_codes?: string[]
          affected_count?: number
          applied_ids?: string[]
          at?: string
          created_at?: string
          failure_code?: string | null
          id?: string
          mutation_id: string
          preview_revision: string
          request_hash: string
          rule_id: string
          skipped?: Json
          space_id: string
          status: string
          target_ids: string[]
          undo?: Json | null
          updated_at?: string
        }
        Update: {
          action_codes?: string[]
          affected_count?: number
          applied_ids?: string[]
          at?: string
          created_at?: string
          failure_code?: string | null
          id?: string
          mutation_id?: string
          preview_revision?: string
          request_hash?: string
          rule_id?: string
          skipped?: Json
          space_id?: string
          status?: string
          target_ids?: string[]
          undo?: Json | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "rule_runs_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rule_runs_space_id_rule_id_fkey"
            columns: ["space_id", "rule_id"]
            isOneToOne: false
            referencedRelation: "rules"
            referencedColumns: ["space_id", "id"]
          },
        ]
      }
      rules: {
        Row: {
          actions: Json
          active: boolean
          conditions: Json
          created_at: string
          deleted_at: string | null
          effective_from: string
          id: string
          name: string
          priority: number
          space_id: string
          updated_at: string
        }
        Insert: {
          actions: Json
          active?: boolean
          conditions: Json
          created_at?: string
          deleted_at?: string | null
          effective_from: string
          id?: string
          name: string
          priority: number
          space_id: string
          updated_at?: string
        }
        Update: {
          actions?: Json
          active?: boolean
          conditions?: Json
          created_at?: string
          deleted_at?: string | null
          effective_from?: string
          id?: string
          name?: string
          priority?: number
          space_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "rules_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      space_merchant_overrides: {
        Row: {
          created_at: string
          display_name: string | null
          logo_path: string | null
          merchant_id: string
          space_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          display_name?: string | null
          logo_path?: string | null
          merchant_id: string
          space_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          display_name?: string | null
          logo_path?: string | null
          merchant_id?: string
          space_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "space_merchant_overrides_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "space_merchant_overrides_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      spaces: {
        Row: {
          base_currency: string | null
          created_at: string
          flags: string[]
          home_country: string | null
          id: string
          inbox_slug: string
          inbox_slug_rotated_at: string | null
          last_active_at: string | null
          name: string | null
          owner_id: string
          plan: string
          settings: Json
          updated_at: string
        }
        Insert: {
          base_currency?: string | null
          created_at?: string
          flags?: string[]
          home_country?: string | null
          id?: string
          inbox_slug: string
          inbox_slug_rotated_at?: string | null
          last_active_at?: string | null
          name?: string | null
          owner_id: string
          plan?: string
          settings?: Json
          updated_at?: string
        }
        Update: {
          base_currency?: string | null
          created_at?: string
          flags?: string[]
          home_country?: string | null
          id?: string
          inbox_slug?: string
          inbox_slug_rotated_at?: string | null
          last_active_at?: string | null
          name?: string | null
          owner_id?: string
          plan?: string
          settings?: Json
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "spaces_base_currency_fkey"
            columns: ["base_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "spaces_home_country_fkey"
            columns: ["home_country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "spaces_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      tags: {
        Row: {
          id: string
          name: string
          space_id: string
        }
        Insert: {
          id?: string
          name: string
          space_id: string
        }
        Update: {
          id?: string
          name?: string
          space_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tags_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      tax_rules: {
        Row: {
          attribution: Json | null
          code: string
          condition: Json
          country_code: string
          currency: string | null
          effective_from: string
          effective_to: string | null
          group: string
          kind: string
          limit_minor: number | null
          source_url: string
        }
        Insert: {
          attribution?: Json | null
          code: string
          condition?: Json
          country_code: string
          currency?: string | null
          effective_from: string
          effective_to?: string | null
          group: string
          kind: string
          limit_minor?: number | null
          source_url: string
        }
        Update: {
          attribution?: Json | null
          code?: string
          condition?: Json
          country_code?: string
          currency?: string | null
          effective_from?: string
          effective_to?: string | null
          group?: string
          kind?: string
          limit_minor?: number | null
          source_url?: string
        }
        Relationships: [
          {
            foreignKeyName: "tax_rules_country_code_fkey"
            columns: ["country_code"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "tax_rules_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      transaction_splits: {
        Row: {
          amount_minor: number
          category_id: string | null
          currency: string
          flow_type: string | null
          id: string
          note: string | null
          space_id: string
          transaction_id: string
        }
        Insert: {
          amount_minor: number
          category_id?: string | null
          currency: string
          flow_type?: string | null
          id?: string
          note?: string | null
          space_id: string
          transaction_id: string
        }
        Update: {
          amount_minor?: number
          category_id?: string | null
          currency?: string
          flow_type?: string | null
          id?: string
          note?: string | null
          space_id?: string
          transaction_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "transaction_splits_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_splits_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "transaction_splits_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_splits_transaction_fkey"
            columns: ["space_id", "transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["space_id", "id"]
          },
        ]
      }
      transaction_tags: {
        Row: {
          space_id: string
          tag_id: string
          transaction_id: string
        }
        Insert: {
          space_id: string
          tag_id: string
          transaction_id: string
        }
        Update: {
          space_id?: string
          tag_id?: string
          transaction_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "transaction_tags_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_tags_tag_fkey"
            columns: ["space_id", "tag_id"]
            isOneToOne: false
            referencedRelation: "tags"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "transaction_tags_transaction_fkey"
            columns: ["space_id", "transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["space_id", "id"]
          },
        ]
      }
      transactions: {
        Row: {
          account_id: string
          amount_minor: number | null
          authorized_date: string | null
          base_amount_minor: number | null
          base_currency: string | null
          booked_date: string | null
          category_id: string | null
          counterparty_name: string | null
          country_code: string | null
          country_confidence: number | null
          country_source: string | null
          currency: string
          display_name: string | null
          effective_date: string
          fingerprint: string | null
          flow_type: string
          flow_type_override: string | null
          fx_rate: number | null
          fx_rate_date: string | null
          id: string
          import_batch_id: string | null
          kind: string
          lat: number | null
          locked_fields: string[]
          lon: number | null
          manual: boolean
          mcc: string | null
          merchant_confidence: number | null
          merchant_id: string | null
          merchant_source: string | null
          merged_into_id: string | null
          method: string | null
          notes: string | null
          original_amount_minor: number | null
          original_currency: string | null
          payment_channel: string | null
          pending_provider_id: string | null
          provider_bank_ref: string | null
          provider_category: string | null
          provider_merchant_id: string | null
          provider_mode: string | null
          provider_txn_id: string | null
          raw_description: string | null
          reconciled_at: string | null
          recurring_series_id: string | null
          removed_at: string | null
          space_id: string
          splits_stale: boolean
          status: string
          superseded_by_id: string | null
          synthetic: boolean
          transfer_id: string | null
        }
        Insert: {
          account_id: string
          amount_minor?: number | null
          authorized_date?: string | null
          base_amount_minor?: number | null
          base_currency?: string | null
          booked_date?: string | null
          category_id?: string | null
          counterparty_name?: string | null
          country_code?: string | null
          country_confidence?: number | null
          country_source?: string | null
          currency: string
          display_name?: string | null
          effective_date?: string
          fingerprint?: string | null
          flow_type?: string
          flow_type_override?: string | null
          fx_rate?: number | null
          fx_rate_date?: string | null
          id?: string
          import_batch_id?: string | null
          kind?: string
          lat?: number | null
          locked_fields?: string[]
          lon?: number | null
          manual?: boolean
          mcc?: string | null
          merchant_confidence?: number | null
          merchant_id?: string | null
          merchant_source?: string | null
          merged_into_id?: string | null
          method?: string | null
          notes?: string | null
          original_amount_minor?: number | null
          original_currency?: string | null
          payment_channel?: string | null
          pending_provider_id?: string | null
          provider_bank_ref?: string | null
          provider_category?: string | null
          provider_merchant_id?: string | null
          provider_mode?: string | null
          provider_txn_id?: string | null
          raw_description?: string | null
          reconciled_at?: string | null
          recurring_series_id?: string | null
          removed_at?: string | null
          space_id: string
          splits_stale?: boolean
          status: string
          superseded_by_id?: string | null
          synthetic?: boolean
          transfer_id?: string | null
        }
        Update: {
          account_id?: string
          amount_minor?: number | null
          authorized_date?: string | null
          base_amount_minor?: number | null
          base_currency?: string | null
          booked_date?: string | null
          category_id?: string | null
          counterparty_name?: string | null
          country_code?: string | null
          country_confidence?: number | null
          country_source?: string | null
          currency?: string
          display_name?: string | null
          effective_date?: string
          fingerprint?: string | null
          flow_type?: string
          flow_type_override?: string | null
          fx_rate?: number | null
          fx_rate_date?: string | null
          id?: string
          import_batch_id?: string | null
          kind?: string
          lat?: number | null
          locked_fields?: string[]
          lon?: number | null
          manual?: boolean
          mcc?: string | null
          merchant_confidence?: number | null
          merchant_id?: string | null
          merchant_source?: string | null
          merged_into_id?: string | null
          method?: string | null
          notes?: string | null
          original_amount_minor?: number | null
          original_currency?: string | null
          payment_channel?: string | null
          pending_provider_id?: string | null
          provider_bank_ref?: string | null
          provider_category?: string | null
          provider_merchant_id?: string | null
          provider_mode?: string | null
          provider_txn_id?: string | null
          raw_description?: string | null
          reconciled_at?: string | null
          recurring_series_id?: string | null
          removed_at?: string | null
          space_id?: string
          splits_stale?: boolean
          status?: string
          superseded_by_id?: string | null
          synthetic?: boolean
          transfer_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "transactions_account_currency_fkey"
            columns: ["space_id", "account_id", "currency"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["space_id", "id", "currency"]
          },
          {
            foreignKeyName: "transactions_base_currency_fkey"
            columns: ["base_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "transactions_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_country_code_fkey"
            columns: ["country_code"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "transactions_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "transactions_import_batch_fkey"
            columns: ["space_id", "import_batch_id"]
            isOneToOne: false
            referencedRelation: "import_batches"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "transactions_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_merged_into_fkey"
            columns: ["space_id", "merged_into_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "transactions_original_currency_fkey"
            columns: ["original_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "transactions_recurring_series_fkey"
            columns: ["space_id", "recurring_series_id"]
            isOneToOne: false
            referencedRelation: "recurring_series"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "transactions_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_superseded_by_fkey"
            columns: ["space_id", "superseded_by_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "transactions_transfer_fkey"
            columns: ["space_id", "transfer_id"]
            isOneToOne: false
            referencedRelation: "transfers"
            referencedColumns: ["space_id", "id"]
          },
        ]
      }
      transfer_suggestions: {
        Row: {
          a_id: string
          b_id: string
          created_at: string
          evidence: Json
          id: string
          kind: string
          score: number
          space_id: string
          status: string
          updated_at: string
        }
        Insert: {
          a_id: string
          b_id: string
          created_at?: string
          evidence?: Json
          id?: string
          kind: string
          score: number
          space_id: string
          status: string
          updated_at?: string
        }
        Update: {
          a_id?: string
          b_id?: string
          created_at?: string
          evidence?: Json
          id?: string
          kind?: string
          score?: number
          space_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "transfer_suggestions_space_id_a_id_fkey"
            columns: ["space_id", "a_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "transfer_suggestions_space_id_b_id_fkey"
            columns: ["space_id", "b_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "transfer_suggestions_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      transfers: {
        Row: {
          created_at: string
          evidence: Json
          fee_txn_ids: string[]
          fx_rate_date: string | null
          fx_spread_currency: string | null
          fx_spread_minor: number | null
          id: string
          inflow_txn_id: string
          kind: string
          outflow_txn_id: string
          score: number
          space_id: string
          status: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          evidence?: Json
          fee_txn_ids?: string[]
          fx_rate_date?: string | null
          fx_spread_currency?: string | null
          fx_spread_minor?: number | null
          id?: string
          inflow_txn_id: string
          kind: string
          outflow_txn_id: string
          score: number
          space_id: string
          status: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          evidence?: Json
          fee_txn_ids?: string[]
          fx_rate_date?: string | null
          fx_spread_currency?: string | null
          fx_spread_minor?: number | null
          id?: string
          inflow_txn_id?: string
          kind?: string
          outflow_txn_id?: string
          score?: number
          space_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "transfers_fx_spread_currency_fkey"
            columns: ["fx_spread_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "transfers_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transfers_space_id_inflow_txn_id_fkey"
            columns: ["space_id", "inflow_txn_id"]
            isOneToOne: true
            referencedRelation: "transactions"
            referencedColumns: ["space_id", "id"]
          },
          {
            foreignKeyName: "transfers_space_id_outflow_txn_id_fkey"
            columns: ["space_id", "outflow_txn_id"]
            isOneToOne: true
            referencedRelation: "transactions"
            referencedColumns: ["space_id", "id"]
          },
        ]
      }
      users: {
        Row: {
          analytics_consent: string | null
          analytics_consent_at: string | null
          checklist_dismissed_at: string | null
          created_at: string
          date_format: string | null
          email: string | null
          full_name: string | null
          id: string
          locale: string | null
          number_format: string | null
          onboarded_at: string | null
          terms_accepted_at: string | null
          terms_version: string | null
          timezone: string | null
          updated_at: string
        }
        Insert: {
          analytics_consent?: string | null
          analytics_consent_at?: string | null
          checklist_dismissed_at?: string | null
          created_at?: string
          date_format?: string | null
          email?: string | null
          full_name?: string | null
          id: string
          locale?: string | null
          number_format?: string | null
          onboarded_at?: string | null
          terms_accepted_at?: string | null
          terms_version?: string | null
          timezone?: string | null
          updated_at?: string
        }
        Update: {
          analytics_consent?: string | null
          analytics_consent_at?: string | null
          checklist_dismissed_at?: string | null
          created_at?: string
          date_format?: string | null
          email?: string | null
          full_name?: string | null
          id?: string
          locale?: string | null
          number_format?: string | null
          onboarded_at?: string | null
          terms_accepted_at?: string | null
          terms_version?: string | null
          timezone?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      valuations: {
        Row: {
          account_id: string
          currency: string
          date: string
          kind: string
          note: string | null
          space_id: string
          value_minor: number
        }
        Insert: {
          account_id: string
          currency: string
          date: string
          kind: string
          note?: string | null
          space_id: string
          value_minor: number
        }
        Update: {
          account_id?: string
          currency?: string
          date?: string
          kind?: string
          note?: string | null
          space_id?: string
          value_minor?: number
        }
        Relationships: [
          {
            foreignKeyName: "valuations_account_fkey"
            columns: ["space_id", "account_id", "currency"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["space_id", "id", "currency"]
          },
          {
            foreignKeyName: "valuations_currency_fkey"
            columns: ["currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "valuations_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      wallets: {
        Row: {
          id: string
          institution_id: string | null
          name: string
          space_id: string
        }
        Insert: {
          id?: string
          institution_id?: string | null
          name: string
          space_id: string
        }
        Update: {
          id?: string
          institution_id?: string | null
          name?: string
          space_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wallets_space_id_fkey"
            columns: ["space_id"]
            isOneToOne: false
            referencedRelation: "spaces"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      [_ in never]: never
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const

