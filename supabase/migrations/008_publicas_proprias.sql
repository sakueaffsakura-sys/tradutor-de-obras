-- 008: cada conta vê e apaga só os próprios arquivos do bucket público (quem grava é a função do servidor)
create policy "ver publicas proprias" on storage.objects for select to authenticated
  using (bucket_id = 'publicas' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "apagar publicas proprias" on storage.objects for delete to authenticated
  using (bucket_id = 'publicas' and (storage.foldername(name))[1] = (select auth.uid())::text);
