-- What a runner reads on (GET-1310): 'plan' (the person's Claude or ChatGPT plan) or 'api_key' (their
-- own Anthropic or OpenAI API key). The key itself stays on their machine; only this is sent.
ALTER TABLE public.own_model_runners ADD COLUMN IF NOT EXISTS auth text;
