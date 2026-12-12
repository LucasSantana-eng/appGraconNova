# Configuração do Supabase

O arquivo `supabase-config.js` contém a URL do projeto e a chave publicável do
Supabase e é publicado junto com o aplicativo. Por ser usado no navegador, seu
conteúdo é público: nunca coloque nele uma chave secreta ou `service_role`.
Proteja os dados usando políticas de acesso adequadas no Supabase.

O projeto deve disponibilizar as tabelas, funções e políticas de acesso usadas
pelo aplicativo e pelo PDV, incluindo `usuarios`, `app_state`,
`submit_table_order` e a função Edge `order-bridge`. Alterar a conexão não copia
os dados nem configura esses recursos no novo projeto.
