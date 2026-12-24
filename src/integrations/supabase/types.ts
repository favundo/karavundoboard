export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.1"
  }
  public: {
    Tables: {
      fiche_tickets_rt: {
        Row: {
          id: string
          asset_id: string
          source: string
          asset: string
          ticket_rt: string
          note: string | null
          technicien: string | null
          created_at: string
        }
        Insert: {
          id?: string
          asset_id: string
          source: string
          asset: string
          ticket_rt: string
          note?: string | null
          technicien?: string | null
          created_at?: string
        }
        Update: {
          id?: string
          asset_id?: string
          source?: string
          asset?: string
          ticket_rt?: string
          note?: string | null
          technicien?: string | null
          created_at?: string
        }
        Relationships: []
      }
      arrivees_workflow: {
        Row: {
          ticket_rt: string
          compte_ldap: boolean
          logiciels_metiers: boolean
          telephone: boolean
          technicien: string | null
          mdp_envoye_at: string | null
          catalogue_mail_at: string | null
          cloture: boolean
          cloture_at: string | null
          updated_at: string
        }
        Insert: {
          ticket_rt: string
          compte_ldap?: boolean
          logiciels_metiers?: boolean
          telephone?: boolean
          technicien?: string | null
          mdp_envoye_at?: string | null
          catalogue_mail_at?: string | null
          cloture?: boolean
          cloture_at?: string | null
          updated_at?: string
        }
        Update: {
          ticket_rt?: string
          compte_ldap?: boolean
          logiciels_metiers?: boolean
          telephone?: boolean
          technicien?: string | null
          mdp_envoye_at?: string | null
          catalogue_mail_at?: string | null
          cloture?: boolean
          cloture_at?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      abcroisiere_inventory: {
        Row: {
          absence: boolean | null
          asset: string
          created_at: string
          dns: string | null
          eset_app: string | null
          id: string
          matricule: string | null
          nom: string
          pseudo: string | null
          remarques: string | null
          service: string
          sn: string | null
          type: string
          uid: string | null
          updated_at: string
          windows_version: string | null
        }
        Insert: {
          absence?: boolean | null
          asset?: string
          created_at?: string
          dns?: string | null
          eset_app?: string | null
          id?: string
          matricule?: string | null
          nom?: string
          pseudo?: string | null
          remarques?: string | null
          service?: string
          sn?: string | null
          type?: string
          uid?: string | null
          updated_at?: string
          windows_version?: string | null
        }
        Update: {
          absence?: boolean | null
          asset?: string
          created_at?: string
          dns?: string | null
          eset_app?: string | null
          id?: string
          matricule?: string | null
          nom?: string
          pseudo?: string | null
          remarques?: string | null
          service?: string
          sn?: string | null
          type?: string
          uid?: string | null
          updated_at?: string
          windows_version?: string | null
        }
        Relationships: []
      }
      agency_inventory: {
        Row: {
          agence: string
          asset: string
          created_at: string
          dns: string | null
          eset_app: string | null
          id: string
          masque: string
          os_version: string
          sn: string
          sous_reseau: string
          type: string
          updated_at: string
        }
        Insert: {
          agence?: string
          asset?: string
          created_at?: string
          dns?: string | null
          eset_app?: string | null
          id?: string
          masque?: string
          os_version?: string
          sn?: string
          sous_reseau?: string
          type?: string
          updated_at?: string
        }
        Update: {
          agence?: string
          asset?: string
          created_at?: string
          dns?: string | null
          eset_app?: string | null
          id?: string
          masque?: string
          os_version?: string
          sn?: string
          sous_reseau?: string
          type?: string
          updated_at?: string
        }
        Relationships: []
      }
      support_appointments: {
        Row: {
          id: string
          uid_user: string
          email_user: string
          uid_technicien: string
          service: string
          asset: string
          type_intervention: string
          date_rdv: string
          duree_minutes: number
          ticket_rt: string | null
          statut: string
          notes: string | null
          rappel_envoye: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          uid_user: string
          email_user: string
          uid_technicien: string
          service: string
          asset: string
          type_intervention: string
          date_rdv: string
          duree_minutes?: number
          ticket_rt?: string | null
          statut?: string
          notes?: string | null
          rappel_envoye?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          uid_user?: string
          email_user?: string
          uid_technicien?: string
          service?: string
          asset?: string
          type_intervention?: string
          date_rdv?: string
          duree_minutes?: number
          ticket_rt?: string | null
          statut?: string
          notes?: string | null
          rappel_envoye?: boolean
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      decommissioned_items: {
        Row: {
          id: string
          asset: string
          serial_number: string | null
          source: string
          traite: boolean
          decommissioned_at: string
        }
        Insert: {
          id?: string
          asset: string
          serial_number?: string | null
          source: string
          traite?: boolean
          decommissioned_at?: string
        }
        Update: {
          id?: string
          asset?: string
          serial_number?: string | null
          source?: string
          traite?: boolean
          decommissioned_at?: string
        }
        Relationships: []
      }
      stock_inventory: {
        Row: {
          absence: boolean | null
          asset: string
          created_at: string
          dns: string | null
          eset_app: string | null
          id: string
          matricule: string | null
          nom: string
          pseudo: string | null
          pret: boolean | null
          pret_utilisateur: string | null
          remarques: string | null
          service: string
          sn: string | null
          type: string
          uid: string | null
          updated_at: string
          warranty_duration: number | null
          warranty_end_date: string | null
          windows_version: string | null
        }
        Insert: {
          absence?: boolean | null
          asset?: string
          created_at?: string
          dns?: string | null
          eset_app?: string | null
          id?: string
          matricule?: string | null
          nom?: string
          pseudo?: string | null
          pret?: boolean | null
          pret_utilisateur?: string | null
          remarques?: string | null
          service?: string
          sn?: string | null
          type?: string
          uid?: string | null
          updated_at?: string
          warranty_duration?: number | null
          warranty_end_date?: string | null
          windows_version?: string | null
        }
        Update: {
          absence?: boolean | null
          asset?: string
          created_at?: string
          dns?: string | null
          eset_app?: string | null
          id?: string
          matricule?: string | null
          nom?: string
          pseudo?: string | null
          pret?: boolean | null
          pret_utilisateur?: string | null
          remarques?: string | null
          service?: string
          sn?: string | null
          type?: string
          uid?: string | null
          updated_at?: string
          warranty_duration?: number | null
          warranty_end_date?: string | null
          windows_version?: string | null
        }
        Relationships: []
      }
      inventory_items: {
        Row: {
          absence: boolean | null
          asset: string
          created_at: string
          dns: string | null
          eset_app: string | null
          id: string
          matricule: string | null
          nom: string
          pseudo: string | null
          remarques: string | null
          service: string
          sn: string | null
          type: string
          uid: string | null
          updated_at: string
          warranty_duration: number | null
          warranty_end_date: string | null
          windows_version: string | null
          synced_at: string | null
          sync_source: string | null
        }
        Insert: {
          absence?: boolean | null
          asset?: string
          created_at?: string
          dns?: string | null
          eset_app?: string | null
          id?: string
          matricule?: string | null
          nom?: string
          pseudo?: string | null
          remarques?: string | null
          service?: string
          sn?: string | null
          type?: string
          uid?: string | null
          updated_at?: string
          warranty_duration?: number | null
          warranty_end_date?: string | null
          windows_version?: string | null
          synced_at?: string | null
          sync_source?: string | null
        }
        Update: {
          absence?: boolean | null
          asset?: string
          created_at?: string
          dns?: string | null
          eset_app?: string | null
          id?: string
          matricule?: string | null
          nom?: string
          pseudo?: string | null
          remarques?: string | null
          service?: string
          sn?: string | null
          type?: string
          uid?: string | null
          updated_at?: string
          warranty_duration?: number | null
          warranty_end_date?: string | null
          windows_version?: string | null
          synced_at?: string | null
          sync_source?: string | null
        }
        Relationships: []
      }
      inventory_sync_runs: {
        Row: {
          id: string
          started_at: string
          finished_at: string | null
          table_name: string
          trigger: string
          uid_declencheur: string | null
          eset_devices: number
          ocs_lookups: number
          matched: number
          updated: number
          unmatched: number
          error_message: string | null
        }
        Insert: {
          id?: string
          started_at?: string
          finished_at?: string | null
          table_name?: string
          trigger: string
          uid_declencheur?: string | null
          eset_devices?: number
          ocs_lookups?: number
          matched?: number
          updated?: number
          unmatched?: number
          error_message?: string | null
        }
        Update: {
          id?: string
          started_at?: string
          finished_at?: string | null
          table_name?: string
          trigger?: string
          uid_declencheur?: string | null
          eset_devices?: number
          ocs_lookups?: number
          matched?: number
          updated?: number
          unmatched?: number
          error_message?: string | null
        }
        Relationships: []
      }
      province_inventory: {
        Row: {
          absence: boolean | null
          asset: string
          created_at: string
          dns: string | null
          eset_app: string | null
          id: string
          matricule: string | null
          nom: string
          pret: boolean | null
          pret_utilisateur: string | null
          pseudo: string | null
          remarques: string | null
          service: string
          sn: string | null
          type: string
          uid: string | null
          updated_at: string
          warranty_duration: number | null
          warranty_end_date: string | null
          windows_version: string | null
        }
        Insert: {
          absence?: boolean | null
          asset?: string
          created_at?: string
          dns?: string | null
          eset_app?: string | null
          id?: string
          matricule?: string | null
          nom?: string
          pret?: boolean | null
          pret_utilisateur?: string | null
          pseudo?: string | null
          remarques?: string | null
          service?: string
          sn?: string | null
          type?: string
          uid?: string | null
          updated_at?: string
          warranty_duration?: number | null
          warranty_end_date?: string | null
          windows_version?: string | null
        }
        Update: {
          absence?: boolean | null
          asset?: string
          created_at?: string
          dns?: string | null
          eset_app?: string | null
          id?: string
          matricule?: string | null
          nom?: string
          pret?: boolean | null
          pret_utilisateur?: string | null
          pseudo?: string | null
          remarques?: string | null
          service?: string
          sn?: string | null
          type?: string
          uid?: string | null
          updated_at?: string
          warranty_duration?: number | null
          warranty_end_date?: string | null
          windows_version?: string | null
        }
        Relationships: []
      }
      printer_inventory: {
        Row: {
          asset: string
          created_at: string
          date_enregistrement: string | null
          emplacement: string | null
          fabricant: string | null
          hostname: string | null
          id: string
          ip: string | null
          mac: string | null
          modele: string | null
          service: string | null
          sn: string | null
          updated_at: string
          warranty_duration: number | null
        }
        Insert: {
          asset?: string
          created_at?: string
          date_enregistrement?: string | null
          emplacement?: string | null
          fabricant?: string | null
          hostname?: string | null
          id?: string
          ip?: string | null
          mac?: string | null
          modele?: string | null
          service?: string | null
          sn?: string | null
          updated_at?: string
          warranty_duration?: number | null
        }
        Update: {
          asset?: string
          created_at?: string
          date_enregistrement?: string | null
          emplacement?: string | null
          fabricant?: string | null
          hostname?: string | null
          id?: string
          ip?: string | null
          mac?: string | null
          modele?: string | null
          service?: string | null
          sn?: string | null
          updated_at?: string
          warranty_duration?: number | null
        }
        Relationships: []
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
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
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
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
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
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
