# Radar Milhas Auto-Coletor (Extensao Chrome MV3)

Extensao de navegador real para coletar tarifas em milhas automaticamente na Smiles, TudoAzul e LATAM Pass sem bloqueios anti-bot de servidor.

## Instalacao no Google Chrome

1. Extraia este pacote em uma pasta permanente no computador.
2. Abra `chrome://extensions` no Google Chrome.
3. Ative o **Modo do desenvolvedor** no canto superior direito.
4. Clique em **Carregar sem compactacao** e selecione a pasta extraida (onde esta o arquivo `manifest.json`).
5. Clique no icone da extensao, cole o Token Admin (`Bearer`), escolha o intervalo em minutos e clique em **Salvar Configuracao**.

A partir dai, a extensao coleta tarifas em segundo plano no intervalo definido e envia diretamente para `https://milhas.hubagy.com/oferta-voos/collect`.
