-- Additive performance indexes for unread badge & sidebar lookups (FR-018)
CREATE INDEX IF NOT EXISTS idx_conversation_members_user_conv
    ON public.conversation_members (user_id, conversation_id);

CREATE INDEX IF NOT EXISTS idx_messages_conv_active_unread
    ON public.messages (conversation_id, sender_id, id)
    WHERE NOT is_removed;

CREATE INDEX IF NOT EXISTS idx_message_reads_user_conv_msg
    ON public.message_reads (user_id, conversation_id, message_id);
