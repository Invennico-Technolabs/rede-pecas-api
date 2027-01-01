
interface PaymentMethodCopy {
  name: string;
  instructions: (orderNumber: string, amount: string) => string;
}

export interface Messages {
  common: {
    accountInactive: () => string;
    // Sent when the AI assistant can't answer (switched off, budget used up,
    // or an API error): the team takes over by hand.
    agentUnavailable: () => string;
    // Sent when one AI call failed: the next message may well work.
    agentTryAgain: () => string;
    unexpectedFile: () => string;
    unexpectedFileButtons: [string];
    /** Used in greetings when the customer's name isn't known. */
    customerFallbackName: string;
  };
  onboarding: {
    welcome: () => string;
    mainMenuBody: (name: string) => string;
    mainMenuListButton: () => string;
    mainMenuRows: { searchParts: string; orderStatus: string; addVehicle: string };
    // Label of the option that switches TO the other language — so it's
    // written in that other language ("🌐 English" in the pt bundle).
    switchLanguageOption: () => string;
    languageSwitched: () => string;
  };
  vin: {
    askVinPrompt: () => string;
    identifying: () => string;
    decodeFailed: () => string;
    decodeFailedButtons: [string, string];
    restartChoiceBody: () => string;
    invalidLength: (length: number) => string;
    modelUnknownNote: () => string;
    confirmBody: (description: string) => string;
    confirmButtons: [string, string];
    alreadyRegistered: (description: string) => string;
    alreadyRegisteredButtons: [string, string];
  };
  document: {
    askPhotoPrompt: () => string;
    received: () => string;
    downloadFailed: () => string;
    processingError: () => string;
    notRecognized: () => string;
    invalid: () => string;
    missingEssentialData: () => string;
    confirmBody: (description: string) => string;
    licensePlateLabel: (plate: string) => string;
    chassisLabel: (vin: string) => string;
    retryButtons: [string, string];
  };
  agent: {
    noStockFound: () => string;
    noStockFoundButtons: [string, string];
    optionNotFound: () => string;
    waitlistConfirmed: (productName: string) => string;
    waitlistDeclined: () => string;
    restockDeclined: () => string;
    choiceExpired: () => string;
    serviceOfferOne: (productName: string, serviceName: string, price: string) => string;
    serviceOfferMany: (productName: string) => string;
    serviceAddButton: (price: string) => string;
    servicePartOnly: () => string;
    serviceListButton: () => string;
    restockNotification: (name: string, productName: string, vehicleSummary: string | null, price: string, supplier: string) => string;
    restockNotificationButtons: [string, string];
    searchListBody: (count: number, part: string, name: string) => string;
    searchListButton: () => string;
    confirmingAvailability: () => string;
    orderItemsSummary: (lines: string[], total: string) => string;
    stockConfirmedIntro: (productNames: string[], customerName: string) => string;
    stockConfirmationCourtesy: () => string;
    stockUnavailable: (productName: string, reference: string) => string;
    stockUnavailableButtons: [string, string];
    basketPartialAvailability: (availableNames: string[], unavailableNames: string[]) => string;
    basketNoneAvailableYet: (unavailableNames: string[]) => string;
    basketAllUnavailable: () => string;
    basketDeclinedNotice: (declinedNames: string[]) => string;
    alternativesListBody: (productName: string, count: number) => string;
    alternativeSkipOption: () => string;
    alternativeCheckingStock: (productName: string) => string;
    noAlternativesFound: (productName: string) => string;
  };
  order: {
    rejected: (orderNumber: string) => string;
    rejectedInPerson: (orderNumber: string) => string;
    statusRequestAck: () => string;
    statusNotFound: () => string;
  };
  /**
   * Individual/company + NIF + address capture, asked once per order right
   * after the supplier confirms stock, before the proforma — replaces the
   * old onboarding NIF/address registration-time prompts.
   */
  orderProfile: {
    askCustomerTypeBody: (name: string) => string;
    askCustomerTypeButtons: [string, string];
    savedProfileSummary: (name: string, address: string, customerType: 'individual' | 'company', nif: string | null) => string;
    savedProfileUseButton: () => string;
    savedProfileEditButton: () => string;
    // Last-look summary sent once address/NIF are in, right before the proforma.
    orderReviewSummary: (
      orderNumber: string,
      items: { description: string; reference: string; price: string }[],
      total: string,
      customerType: 'individual' | 'company',
      nif: string | null,
      address: string
    ) => string;
  };
  payment: {
    methods: {
      bankTransfer: PaymentMethodCopy;
      bankDeposit: PaymentMethodCopy;
      multicaixaExpress: PaymentMethodCopy;
      mobilePOS: PaymentMethodCopy;
    };
    askMethodBody: (orderNumber: string, amount: string) => string;
    askMethodButtons: [string, string, string];
    proofReceivedCustomer: (customerName: string) => string;
    extraProofReceived: (orderNumber: string) => string;
    extraFileNotProof: (orderNumber: string) => string;
    chooseMethodBeforeProof: (orderNumber: string) => string;
    proofInvalid: () => string;
    supplierDeliveryNotice: (productName: string, reference: string, quantity: number, orderNumber: string) => string;
  };
  pdf: {
    proforma: {
      companyName: string;
      tagline: string;
      phone: string;
      email: string;
      title: string;
      numberLabel: (orderNumber: string) => string;
      dateLabel: (date: string) => string;
      validityLabel: (date: string) => string;
      clientHeader: string;
      nameLabel: (name: string) => string;
      whatsappLabel: (phone: string) => string;
      clientDataNote: string;
      tableDescription: string;
      tableReference: string;
      tableQty: string;
      tableUnitPrice: string;
      tableTotal: string;
      supplierLabel: (supplier: string) => string;
      totalDue: string;
      servicesHeader: () => string;
      servicesTotal: () => string;
      paymentInstructionsHeader: string;
      bankLine: string;
      multicaixaLine: string;
      referenceLine: (orderNumber: string) => string;
      afterPaymentLine: string;
      termsNote: string;
      footer: string;
    };
    sendMessage: {
      documentCaption: (orderNumber: string) => string;
    };
    finalInvoice: {
      notification: (customerName: string) => string;
      documentCaption: (orderNumber: string) => string;
      orderStatusButtonLabel: () => string;
    };
    invoice: {
      headerTitle: string;
      tagline: string;
      nifLine: string;
      title: string;
      numberLabel: (num: string) => string;
      dateLabel: (date: string) => string;
      clientHeader: string;
      nameLabel: (name: string) => string;
      whatsappLabel: (phone: string) => string;
      tableDescription: string;
      tableReference: string;
      tableQty: string;
      tableUnitPrice: string;
      tableTotal: string;
      defaultProductName: string;
      totalPaid: string;
      servicesHeader: () => string;
      servicesTotal: () => string;
      agtStamp: string;
    };
  };
  adminAuth: {
    resetCode: (code: string) => string;
  };
  admin: {
    stockConfirmationNeeded: (
      orderNumber: string,
      productName: string,
      reference: string,
      supplier: string,
      amount: string,
      customerName: string,
      customerPhone: string
    ) => string;
    confirmButtonLabel: () => string;
    unavailableButtonLabel: () => string;
    reminderBody: (customerName: string, productName: string, orderNumber: string) => string;
    confirmedAck: (orderNumber: string) => string;
    unavailableAck: (orderNumber: string) => string;
    itemRecordedWaitingOnOthers: (orderNumber: string) => string;
    itemRecordedAlternativeSearch: (orderNumber: string) => string;
    itemRecordedAllUnavailable: (orderNumber: string) => string;
    alreadyHandled: (orderNumber: string) => string;
    useButtonsPrompt: () => string;
    approvePaymentButtonLabel: () => string;
    rejectPaymentButtonLabel: () => string;
    paymentApprovedAck: (orderNumber: string) => string;
    paymentRejectedAck: (orderNumber: string) => string;
    inPersonPaymentRequested: (
      orderNumber: string,
      methodName: string,
      amount: string,
      customerName: string,
      customerPhone: string,
      address: string
    ) => string;
    paymentProofReceived: (
      orderNumber: string,
      methodName: string,
      amount: string,
      customerName: string,
      customerPhone: string
    ) => string;
    orderStatusRequested: (
      orderNumber: string,
      placedDate: string,
      status: string,
      partsSummary: string,
      amountPaid: string,
      customerName: string,
      customerPhone: string,
      address: string
    ) => string;
    inactiveCustomerAttempt: (name: string, phone: string) => string;
    agentUnavailable: (name: string, phone: string, reason: AgentUnavailableReason) => string;
    /** One-line texts for the panel's notification bell. */
    paymentProofAlert: (orderNumber: string, methodName: string, amount: string, customerPhone: string) => string;
    inPersonPaymentAlert: (orderNumber: string, methodName: string, amount: string, customerPhone: string) => string;
    supplierInquiryAlert: (customerPhone: string, query: string) => string;
    supplierInquiry: (name: string, phone: string, vehicle: string, query: string, details: string) => string;
    aiBudgetAlert: (threshold: number, spend: string, budget: string, month: string) => string;
    /** Titles and one-line details that fill the `admin_general_alert` template. */
    alertTitles: {
      orderStatus: string;
      supplierInquiry: string;
      inactiveCustomer: string;
      agentUnavailable: string;
      aiBudget: string;
    };
    reminderDetail: (customerName: string) => string;
    inactiveCustomerDetail: () => string;
    agentUnavailableDetail: (reason: AgentUnavailableReason) => string;
  };
}

/** Why the AI assistant couldn't answer a customer. */
export type AgentUnavailableReason = 'switched_off' | 'budget_used' | 'ai_error';

const AGENT_UNAVAILABLE_REASONS: Record<'pt' | 'en', Record<AgentUnavailableReason, string>> = {
  pt: {
    switched_off: 'a IA está desligada no painel admin',
    budget_used: 'o orçamento mensal da IA esgotou',
    ai_error: 'erro da IA',
  },
  en: {
    switched_off: 'AI is switched off in the admin panel',
    budget_used: 'the monthly AI budget is used up',
    ai_error: 'an AI error',
  },
};

const pt: Messages = {
  /**
   * Generic fallback replies used across button/choice flows when the
   * customer's response doesn't match an expected option, or repeats one
   * already handled.
   */
  common: {
    accountInactive: () =>
      `⚠️ A sua conta está inactiva. A nossa equipa de suporte entrará em contacto consigo em breve.`,
    agentUnavailable: () =>
      `🙏 Obrigado pela tua mensagem! O nosso assistente automático não está disponível neste momento, mas a nossa equipa já foi avisada e vai responder-te aqui em breve.`,
    agentTryAgain: () =>
      `🙏 Desculpa, não consegui processar a tua mensagem. Podes enviá-la de novo daqui a um momento?`,
    unexpectedFile: () =>
      `📎 Recebemos o teu ficheiro, mas não estávamos à espera de nenhum.\n\n` +
      `Diz-nos por mensagem em que podemos ajudar. Se queres adicionar um veículo, toca no botão abaixo 👇`,
    unexpectedFileButtons: ['Adicionar veículo'],
    customerFallbackName: 'Cliente',
  },
  /**
   * Customer profile registration flow — welcome/greeting, name/NIF/address
   * collection prompts, and the hand-off into vehicle identification once
   * the profile is complete.
   */
  onboarding: {
    welcome: () =>
      `Olá! Bem-vindo à Rede Peças, a tua plataforma automóvel angolana!\n\n` +
      `Eu sou o Xico Peças, o teu assistente.\n\n` +
      `Nos nossos fornecedores vou encontrar as melhores opções para ti — rápido.\n\n` +
      `Peças  •  Lubrificantes  •  Acessórios  •  Serviços\n\n` +
      `Vais poupar tempo, combustível, saldo e stress.\n\n` +
      `Vamos começar! Como te chamas?`,
    mainMenuBody: (name) =>
      `👋 Olá de novo, *${name}*! Bem-vindo de volta à *Rede Peças*. 😊\n\n` +
      `Como te posso ajudar hoje?`,
    mainMenuListButton: () => 'Ver opções',
    mainMenuRows: { searchParts: '🔎 Procurar peças', orderStatus: '📦 Estado do pedido', addVehicle: '➕ Outro carro' },
    switchLanguageOption: () => '🌐 English',
    languageSwitched: () => `✅ Idioma alterado para *Português*.`,
  },
  /**
   * VIN-based vehicle identification — prompt for the chassis number,
   * NHTSA decode failure/retry handling, and confirm/already-registered
   * responses once a vehicle is decoded.
   */
  vin: {
    askVinPrompt: () =>
      `🔢 Perfeito! Envia o número de chassi (VIN) — 17 caracteres, encontras ` +
      `no documento do veículo ou gravado no próprio chassi.`,
    identifying: () => `🔍 A identificar a viatura pelo número de chassi...`,
    decodeFailed: () =>
      `⚠️ Não consegui identificar esse número de chassi.\n\n` +
      `Queres tentar identificar o veículo de outra forma, ou preencher os dados manualmente?`,
    decodeFailedButtons: ['🔄 Tentar novamente', '✍️ Manual'],
    restartChoiceBody: () =>
      `Sem problema! Como preferes identificar o veículo? 👇`,
    invalidLength: (length) =>
      `⚠️ Isso não parece ser um VIN válido — tem ${length} caracteres, mas um VIN tem sempre *17*.\n\n` +
      `Confere o número e envia novamente, ou escolhe outra opção abaixo 👇`,
    modelUnknownNote: () => `modelo não identificado`,
    confirmBody: (description) =>
      `✅ Viatura identificada!\n\n🚗 *${description}*\n\nÉ este o teu carro?`,
    confirmButtons: ['✅ Sim, é este', '❌ Não, é outro'],
    alreadyRegistered: (description) =>
      `Parece que esta viatura já está no teu perfil! 😊\n\n🚗 *${description}*\n\n` +
      `Queres procurar uma peça para este carro, ou adicionar uma viatura diferente?`,
    alreadyRegisteredButtons: ['🔍 Procurar peça', '➕ Carro diferente'],
  },
  /**
   * Vehicle-document photo identification (Claude Vision extraction) —
   * prompts, download/processing errors, and the resulting
   * make/model confirmation.
   */
  document: {
    askPhotoPrompt: () =>
      `📄 Perfeito! Tira uma foto nítida do documento do veículo (livrete/Título) e envia aqui.\n\n` +
      `Garante que o texto está legível e bem iluminado.`,
    received: () => `📄 Recebi a foto. A ler os dados do documento...`,
    downloadFailed: () =>
      `⚠️ Não consegui descarregar a imagem. Por favor tenta enviar novamente, ` +
      `ou responde *"não tenho"* para preencheres os dados manualmente.`,
    processingError: () =>
      `⚠️ Ocorreu um erro ao processar o documento. Por favor tenta novamente, ` +
      `ou responde *"não tenho"* para preencheres os dados manualmente.`,
    notRecognized: () =>
      `Essa imagem não parece ser um documento de viatura (livrete/Título do Veículo).\n\n` +
      `Podes enviar o número de chassi (VIN) por texto, tentar outra foto, ` +
      `ou responder *"não tenho"* para preencheres os dados manualmente.`,
    invalid: () =>
      `Tive dificuldade em ler essa imagem. Acontece! 📸\n\n` +
      `Algumas dicas:\n` +
      `• Garante que o documento está bem iluminado\n` +
      `• Segura a câmara firme e perto\n` +
      `• Evita reflexos ou sombras no texto\n\n` +
      `Tenta novamente, ou toca abaixo para inserires os dados manualmente.`,
    missingEssentialData: () =>
      `⚠️ Consegui ler o documento mas faltam dados essenciais (marca/modelo).\n\n` +
      `Por favor tenta outra foto, ou responde *"não tenho"* para preencheres os dados manualmente.`,
    confirmBody: (description) =>
      `✅ Dados lidos do documento!\n\n🚗 *${description}*\n\nÉ este o teu carro?`,
    licensePlateLabel: (plate) => `Matrícula: ${plate}`,
    chassisLabel: (vin) => `Chassi: ${vin}`,
    retryButtons: ['🔄 Tentar novamente', '✍️ Manual'],
  },
  /**
   * Product search and stock/order lifecycle messages — search results,
   * waitlist/restock notifications, related-service upsell, and
   * supplier stock-confirmation outcomes.
   */
  agent: {
    noStockFound: () =>
      `Infelizmente não encontrei essa peça em stock agora. 😔\n\n` +
      `Posso registar-te na lista de espera e avisar-te assim que estiver disponível.\n\n` +
      `Queres que eu faça isso?`,
    noStockFoundButtons: ['✅ Sim, avisa-me', '❌ Não, obrigado'],
    optionNotFound: () =>
      `Não consegui identificar a opção escolhida. Por favor responde com o número (ex: 1, 2 ou 3).`,
    waitlistConfirmed: (productName) =>
      `✅ Perfeito! Vou avisar-te assim que *${productName}* estiver disponível.`,
    waitlistDeclined: () => `Sem problema! 👍`,
    restockDeclined: () =>
      `Sem problema! 👍 Se precisares de alguma coisa, é só dizer — estamos aqui para ajudar.`,
    choiceExpired: () => `Essa opção já não está disponível. Diz-me o que precisas e eu ajudo-te. 🙂`,
    serviceOfferOne: (productName, serviceName, price) =>
      `🔧 Queres que façamos a instalação de *${productName}*?\n\n*${serviceName}* — ${price}`,
    serviceOfferMany: (productName) =>
      `🔧 Queres um serviço de instalação para *${productName}*? Escolhe um, ou só a peça.`,
    serviceAddButton: (price) => `✅ Sim · ${price}`,
    servicePartOnly: () => `Só a peça`,
    serviceListButton: () => `Ver serviços`,
    restockNotification: (name, productName, vehicleSummary, price, supplier) =>
      `📦 Boas notícias, ${name}! 🎉\n\n` +
      `A peça que estavas à espera já está disponível em stock:\n\n` +
      `🔧 *${productName}*${vehicleSummary ? ` — ${vehicleSummary}` : ''}\n` +
      `💰 ${price} · ${supplier}\n\n` +
      `Queres fazer o pedido agora?`,
    restockNotificationButtons: ['✅ Pedir agora', '❌ Agora não'],
    orderItemsSummary: (lines, total) => `🛒 *O teu pedido*\n\n${lines.join('\n')}\n\n*Total: ${total}*`,
    confirmingAvailability: () =>
      `Óptima escolha! 👍\n\n` +
      `Deixa-me só confirmar a disponibilidade com o fornecedor antes de avançarmos.\n\n` +
      `Isto costuma demorar alguns minutos — já volto! ⏳`,
    stockConfirmedIntro: (productNames, customerName) =>
      productNames.length === 1
        ? `Boas notícias, ${customerName}! ✅\n\n` +
          `O fornecedor confirmou que *${productNames[0]}* está disponível e reservado para ti.`
        : `Boas notícias, ${customerName}! ✅\n\n` +
          `O fornecedor confirmou que estas ${productNames.length} peças estão disponíveis e reservadas para ti:\n\n` +
          productNames.map((name) => `• *${name}*`).join('\n'),
    stockConfirmationCourtesy: () =>
      `Desculpa a demora! 🙏\n\n` +
      `Ainda estamos a confirmar a disponibilidade com o fornecedor.\n` +
      `Assim que tivermos confirmação, continuamos aqui mesmo no WhatsApp.\n\n` +
      `Obrigado pela paciência! 😊`,
    stockUnavailable: (productName, reference) =>
      `Desculpa. 😔\n\n` +
      `O fornecedor acabou de confirmar que *${productName}* (Ref: ${reference}) já não está disponível.\n\n` +
      `Não foi cobrado nenhum pagamento — não há nada com que te preocupares. 👍\n\n` +
      `Queres que eu procure uma alternativa?`,
    stockUnavailableButtons: ['✅ Alternativas', '❌ Lista de espera'],
    basketPartialAvailability: (availableNames, unavailableNames) =>
      `Boas notícias — ${availableNames.join(', ')} ${availableNames.length > 1 ? 'estão' : 'está'} disponíve${availableNames.length > 1 ? 'is' : 'l'}! ✅\n\n` +
      `⚠️ Infelizmente ${unavailableNames.join(', ')} ${unavailableNames.length > 1 ? 'não estão' : 'não está'} disponíve${unavailableNames.length > 1 ? 'is' : 'l'} no momento. Vou procurar alternativas para ti.`,
    basketNoneAvailableYet: (unavailableNames) =>
      `⚠️ Infelizmente ${unavailableNames.join(', ')} ${unavailableNames.length > 1 ? 'não estão' : 'não está'} disponíve${unavailableNames.length > 1 ? 'is' : 'l'} no momento. Vou procurar alternativas para ti.`,
    basketAllUnavailable: () =>
      `Desculpa. 😔\n\nO fornecedor confirmou que nenhum dos itens deste pedido está disponível no momento.\n\nNão foi cobrado nenhum pagamento — não há nada com que te preocupares. 👍`,
    basketDeclinedNotice: (declinedNames) =>
      `Sem problema — segui em frente sem ${declinedNames.join(', ')}. 👍`,
    alternativesListBody: (productName, count) =>
      `Encontrei ${count} alternativa${count > 1 ? 's' : ''} para *${productName}*. Qual preferes? 👇`,
    alternativeSkipOption: () => `Nenhuma, saltar item`,
    alternativeCheckingStock: (productName) =>
      `✅ Escolheste *${productName}*.\n\nVou só confirmar a disponibilidade com o fornecedor — já volto! ⏳`,
    noAlternativesFound: (productName) =>
      `Desculpa, não encontrei nenhuma alternativa para *${productName}* no momento. 😔\n\n` +
      `Queres entrar na lista de espera? Avisamos-te assim que estiver disponível.`,
    searchListBody: (count, part, name) =>
      `Boas notícias, ${name}! 🙌 Encontrei ${count} opção(ões) de *${part}*. Escolhe uma abaixo 👇`,
    searchListButton: () => 'Ver opções',
  },
  /**
   * Order-level customer notices, currently just the payment-rejection
   * message sent when a submitted proof couldn't be confirmed.
   */
  order: {
    rejectedInPerson: (orderNumber) =>
      `Não conseguimos concluir o pagamento presencial do pedido ${orderNumber}. 😔\n\n` +
      `Se ainda queres a encomenda ou achas que isto é um erro, responde aqui e a nossa equipa ajuda-te. 👇`,
    rejected: (orderNumber) =>
      `Infelizmente não conseguimos confirmar o teu pagamento para o pedido ${orderNumber}. 😔\n\n` +
      `Isto pode acontecer se o comprovativo estava pouco nítido ou a referência de pagamento estava em falta.\n\n` +
      `Se achas que isto é um erro, responde aqui e um dos nossos colaboradores vai ajudar-te a resolver isso já. 👇`,
    statusRequestAck: () =>
      `Obrigado! 🙏\n\nA nossa equipa de suporte vai contactar-te em breve com a informação mais recente sobre o teu pedido.\n\nGeralmente respondemos em poucos minutos durante o horário de funcionamento (Seg–Sáb, 8h–18h).`,
    statusNotFound: () =>
      `Ainda não encontrei nenhum pedido pago associado ao teu número. Se achas que isto é um erro, responde aqui e um dos nossos colaboradores vai ajudar-te. 👇`,
  },
  orderProfile: {
    askCustomerTypeBody: (name) =>
      `Antes de te enviar a proforma, ${name}, só preciso de alguns dados para a factura e a entrega.\n\n` +
      `Compras como *particular* ou para uma *empresa*?`,
    askCustomerTypeButtons: ['👤 Particular', '🏢 Empresa'],
    savedProfileSummary: (name, address, customerType, nif) =>
      `Entregar no teu endereço habitual, ${name}?\n\n` +
      `📍 ${address}\n` +
      (customerType === 'company' ? `🏢 Empresa${nif ? ` · NIF ${nif}` : ''}` : `👤 Particular${nif ? ` · NIF ${nif}` : ''}`),
    savedProfileUseButton: () => '✅ Sim, usar este',
    savedProfileEditButton: () => '✏️ Actualizar dados',
    orderReviewSummary: (orderNumber, items, total, customerType, nif, address) =>
      `📋 *Resumo do pedido — ${orderNumber}*\n\n` +
      items.map((i) => `• ${i.description}${i.reference && i.reference !== '—' ? ` (Ref ${i.reference})` : ''} — ${i.price}`).join('\n') +
      `\n*Total: ${total}*\n\n` +
      `${customerType === 'company' ? '🏢 Empresa' : '👤 Particular'}${nif ? ` · NIF ${nif}` : ''}\n` +
      `📍 ${address}`,
  },
  /**
   * Payment flow — per-method instructions (bank transfer/deposit,
   * Multicaixa Express, mobile POS), method-selection prompts, proof
   * receipt/invalid handling, and the supplier delivery notice.
   */
  payment: {
    methods: {
      bankTransfer: {
        name: 'Transferência Bancária',
        instructions: (orderNumber, amount) =>
          `🏦 *Transferência Bancária*\n\n` +
          `Banco: Standard Bank\n` +
          `Nº Conta: 1006783199\n` +
          `IBAN: AO06 0060 0140 0100 6783 19914\n` +
          `Titular: Rede Peças, Lda\n` +
          `Valor: *${amount}*\n` +
          `Referência: *${orderNumber}* _(obrigatório)_\n\n` +
          `Após a transferência, envia aqui o comprovativo (foto ou PDF) e nós tratamos do resto. 📸`,
      },
      bankDeposit: {
        name: 'Depósito Bancário',
        instructions: (orderNumber, amount) =>
          `🏧 *Depósito Bancário*\n\n` +
          `Banco: Standard Bank\n` +
          `Nº Conta: 1006783199\n` +
          `IBAN: AO06 0060 0140 0100 6783 19914\n` +
          `Titular: Rede Peças, Lda\n` +
          `Valor: *${amount}*\n` +
          `Referência: *${orderNumber}* _(escreve no talão)_\n\n` +
          `Após o depósito, envia aqui a foto do talão. 📸`,
      },
      multicaixaExpress: {
        name: 'Multicaixa Express',
        instructions: (orderNumber, amount) =>
          `📱 *Multicaixa Express*\n\n` +
          `Número: *+244 948 14 25 14*\n` +
          `Valor: *${amount}*\n` +
          `Referência: *${orderNumber}* _(coloca na descrição)_\n\n` +
          `Após o pagamento, envia aqui o screenshot da confirmação. 📸`,
      },
      mobilePOS: {
        name: 'TPA Móvel (Terminal de Pagamento)',
        instructions: (orderNumber, amount) =>
          `💳 *TPA Móvel*\n\n` +
          `Um agente da Rede Peças irá até ti com o terminal de pagamento.\n\n` +
          `Valor a pagar: *${amount}*\n` +
          `Pedido: *${orderNumber}*\n\n` +
          `A nossa equipa entrará em contacto para combinar a visita. 🚗`,
      },
    },
    askMethodBody: (orderNumber, amount) =>
      `💰 *Como preferes pagar?*\n\n` +
      `Pedido: *${orderNumber}*\n` +
      `Valor: *${amount}*\n\n` +
      `Escolhe uma opção:\n\n` +
      `_Se escolheres Transferência/Depósito ou Multicaixa Express, usa o Número do Pedido como referência._`,
    askMethodButtons: ['🏦 Banco', '📱 Multicaixa', '💳 Mobile POS (TPA)'],
    proofReceivedCustomer: (customerName) =>
      `Recebido, obrigado ${customerName}! 🙏\n\n` +
      `Vamos verificar o teu pagamento e emitir a factura oficial em breve.\n\n` +
      `Isto costuma demorar menos de 30 minutos em horário de expediente (Seg–Sáb, 8h–18h).\n` +
      `Avisamos assim que estiver pronto! ⏳`,
    extraProofReceived: (orderNumber) =>
      `✅ Recebemos este comprovativo para o pedido *${orderNumber}*.\n\n` +
      `A nossa equipa vai verificá-lo e avisamos-te assim que o pagamento estiver confirmado. ⏳`,
    extraFileNotProof: (orderNumber) =>
      `⚠️ Não conseguimos confirmar este ficheiro como comprovativo de pagamento do pedido *${orderNumber}*.\n\n` +
      `Se é um comprovativo, envia-o novamente — foto ou PDF, com o valor, a data e a referência bem visíveis. 📸\n\n` +
      `Se querias adicionar um veículo, escreve *"adicionar veículo"* e escolhe a opção da foto.`,
    chooseMethodBeforeProof: (orderNumber) =>
      `Recebemos o teu comprovativo, mas ainda falta escolheres o método de pagamento do pedido *${orderNumber}*.\n\n` +
      `Escolhe como pagaste 👇 e depois envia o comprovativo novamente.`,
    proofInvalid: () =>
      `⚠️ Não conseguimos confirmar este comprovativo de pagamento.\n\n` +
      `Por favor faz upload de um comprovativo de pagamento válido novamente — foto ou PDF, ` +
      `garantindo que mostra claramente o valor, a data e a referência do pagamento. 📸`,
    supplierDeliveryNotice: (productName, reference, quantity, orderNumber) =>
      `📦 *NOVO PEDIDO CONFIRMADO — REDE PEÇAS*\n\n` +
      `Por favor prepare o seguinte artigo para entrega:\n\n` +
      `🔧 Peça: *${productName}*\n` +
      `📋 Referência: ${reference}\n` +
      `🔢 Quantidade: ${quantity}\n` +
      `📋 Nº Pedido: *${orderNumber}*\n\n` +
      `A equipa da Rede Peças entrará em contacto para coordenar a recolha.\n` +
      `Obrigado pela parceria! 🙏`,
  },
  /**
   * Static and templated text for the generated PDFs (proforma and final
   * invoice) plus the WhatsApp captions/notifications sent alongside them.
   */
  pdf: {
    proforma: {
      companyName: 'REDE PEÇAS',
      tagline: 'Plataforma Automotiva de Angola',
      phone: 'Tel: +244 900 000 000',
      email: 'Email: info@redepecas.ao',
      title: 'FACTURA PROFORMA',
      numberLabel: (orderNumber) => `Nº: ${orderNumber}`,
      dateLabel: (date) => `Data: ${date}`,
      validityLabel: (date) => `Validade: ${date}`,
      clientHeader: 'CLIENTE',
      nameLabel: (name) => `Nome: ${name}`,
      whatsappLabel: (phone) => `WhatsApp: ${phone}`,
      clientDataNote: '(Dados completos a fornecer no momento do pagamento)',
      tableDescription: 'Descrição',
      tableReference: 'Referência',
      tableQty: 'Qtd',
      tableUnitPrice: 'Preço Unit.',
      tableTotal: 'Total',
      supplierLabel: (supplier) => `Fornecedor: ${supplier}`,
      totalDue: 'TOTAL A PAGAR:',
      servicesHeader: () => 'Serviços',
      servicesTotal: () => 'Total dos serviços',
      paymentInstructionsHeader: 'INSTRUÇÕES DE PAGAMENTO',
      bankLine: '• Transferência bancária (Standard Bank): Nº Conta 1006783199 · IBAN AO06 0060 0140 0100 6783 19914',
      multicaixaLine: '• Multicaixa Express: +244 948 14 25 14',
      referenceLine: (orderNumber) => `• Referência obrigatória na transferência: ${orderNumber}`,
      afterPaymentLine: '• Após pagamento, envie comprovativo para este WhatsApp',
      termsNote:
        'Esta proforma tem validade de 48 horas. O stock é reservado apenas após confirmação do pagamento. ' +
        'A Rede Peças actua como intermediário entre o cliente e o fornecedor.',
      footer: 'Rede Peças — Plataforma Automotiva de Angola  |  info@redepecas.ao',
    },
    sendMessage: {
      documentCaption: (orderNumber) => `Factura Proforma Nº ${orderNumber} — Rede Peças`,
    },
    finalInvoice: {
      notification: (customerName) =>
        `O teu pagamento foi confirmado, ${customerName}! ✅\n\n` +
        `A tua factura oficial segue em anexo — guarda-a para os teus registos.\n\n` +
        `Obrigado por escolheres a Rede Peças.\n` +
        `Esperamos ver-te em breve! 🙏 🚗`,
      documentCaption: (orderNumber) => `Factura Comercial Nº ${orderNumber} — Rede Peças`,
      orderStatusButtonLabel: () => '📦 Estado do pedido',
    },
    invoice: {
      headerTitle: 'REDE PEÇAS - FACTURA',
      tagline: 'Plataforma Automotiva de Angola',
      nifLine: 'NIF: 5001234567 (Certificado AGT)',
      title: 'FACTURA COMERCIAL',
      numberLabel: (num) => `Factura Nº: ${num}`,
      dateLabel: (date) => `Data Emissão: ${date}`,
      clientHeader: 'CLIENTE',
      nameLabel: (name) => `Nome: ${name}`,
      whatsappLabel: (phone) => `WhatsApp: ${phone}`,
      tableDescription: 'Descrição',
      tableReference: 'Referência',
      tableQty: 'Qtd',
      tableUnitPrice: 'Preço Unit.',
      tableTotal: 'Total',
      defaultProductName: 'Peça Automóvel',
      totalPaid: 'TOTAL PAGO:',
      servicesHeader: () => 'Serviços',
      servicesTotal: () => 'Total dos serviços',
      agtStamp: 'Processado por computador. Emitido de acordo com as regras de facturação da AGT Angola.',
    },
  },
  /**
   * Admin panel password-reset code, delivered to the admin's own
   * WhatsApp number.
   */
  adminAuth: {
    resetCode: (code) =>
      `🔐 Código de recuperação de senha do painel Rede Peças: *${code}*\n\n` +
      `Válido por 10 minutos. Se não pediste isto, ignora esta mensagem.`,
  },
  /**
   * Admin-facing WhatsApp push notifications and their reply
   * acknowledgments — stock confirmation, in-person payment requests,
   * and payment-proof approval/rejection.
   */
  admin: {
    stockConfirmationNeeded: (orderNumber, productName, reference, supplier, amount, customerName, customerPhone) =>
      `🔔 *CONFIRMAÇÃO DE STOCK NECESSÁRIA*\n\n` +
      `Pedido: *${orderNumber}* (AINDA NÃO PAGO)\n` +
      `Peça: ${productName} · Ref: ${reference}\n` +
      `Fornecedor: ${supplier}\n` +
      `Valor: ${amount}\n` +
      `Cliente: ${customerName} · ${customerPhone}\n\n` +
      `⚠️ Por favor confirma com o fornecedor que este artigo está fisicamente disponível antes do cliente pagar.\n\n` +
      `📲 Consulta a plataforma admin da Rede Peças.`,
    confirmButtonLabel: () => '✅ Confirmado',
    unavailableButtonLabel: () => '⚠️ Indisponível',
    reminderBody: (customerName, productName, orderNumber) =>
      `⏰ *LEMBRETE — Cliente à espera*\n\n` +
      `${customerName} está à espera há 5 minutos pela confirmação de stock de:\n\n` +
      `${productName} · ${orderNumber}\n\n` +
      `Por favor confirma ou recusa o mais rápido possível na plataforma admin da Rede Peças.`,
    confirmedAck: (orderNumber) => `✅ Stock confirmado para o pedido *${orderNumber}*. O cliente responde primeiro às perguntas sobre instalação e entrega; depois recebe a proforma e as opções de pagamento.`,
    unavailableAck: (orderNumber) => `⚠️ Pedido *${orderNumber}* marcado como indisponível. Cliente foi notificado.`,
    itemRecordedWaitingOnOthers: (orderNumber) =>
      `✅ Registado para o pedido *${orderNumber}*. Ainda a aguardar a tua confirmação sobre os outros artigos deste pedido — nada foi enviado ao cliente ainda.`,
    itemRecordedAlternativeSearch: (orderNumber) =>
      `✅ Registado para o pedido *${orderNumber}*. O cliente está agora a escolher uma alternativa para o(s) artigo(s) indisponível(eis) — a proforma só será enviada depois disso.`,
    itemRecordedAllUnavailable: (orderNumber) =>
      `⚠️ Todos os artigos do pedido *${orderNumber}* ficaram indisponíveis. Cliente foi notificado — nenhuma proforma foi enviada.`,
    alreadyHandled: (orderNumber) => `O pedido *${orderNumber}* já foi tratado — nada a fazer.`,
    useButtonsPrompt: () => `Por favor usa os botões na mensagem de confirmação de stock. 👆`,
    approvePaymentButtonLabel: () => '✅ Aprovar',
    rejectPaymentButtonLabel: () => '❌ Rejeitar',
    paymentApprovedAck: (orderNumber) => `✅ Aprovado! Fatura enviada ao cliente do pedido *${orderNumber}*.`,
    paymentRejectedAck: (orderNumber) => `❌ Pedido *${orderNumber}* rejeitado. Cliente foi notificado.`,
    inPersonPaymentRequested: (orderNumber, methodName, amount, customerName, customerPhone, address) =>
      `💳 *PAGAMENTO PRESENCIAL SOLICITADO*\n\n` +
      `Pedido: *${orderNumber}*\n` +
      `Método: ${methodName}\n` +
      `Valor: ${amount}\n` +
      `Cliente: ${customerName} · ${customerPhone}\n` +
      `Endereço: ${address}\n\n` +
      `Leva o terminal até ao cliente e aprova o pagamento abaixo assim que for recebido.`,
    paymentProofReceived: (orderNumber, methodName, amount, customerName, customerPhone) =>
      `🧾 *COMPROVATIVO DE PAGAMENTO RECEBIDO*\n\n` +
      `Pedido: *${orderNumber}*\n` +
      `Método: ${methodName}\n` +
      `Valor: ${amount}\n` +
      `Cliente: ${customerName} · ${customerPhone}\n\n` +
      `Revê o comprovativo em anexo e depois:\n` +
      `✅ Aprovar e Emitir Fatura\n` +
      `❌ Rejeitar — Pagamento Inválido`,
    orderStatusRequested: (orderNumber, placedDate, status, partsSummary, amountPaid, customerName, customerPhone, address) =>
      `📦 *PEDIDO DE ESTADO DE ENCOMENDA*\n\n` +
      `Nº Pedido: *${orderNumber}*\n` +
      `Data: ${placedDate}\n` +
      `Estado: *${status}*\n` +
      `Artigo(s): ${partsSummary}\n` +
      `Valor: *${amountPaid}*\n` +
      `Cliente: *${customerName}* (${customerPhone})\n` +
      `Endereço: ${address}`,
    inactiveCustomerAttempt: (name, phone) =>
      `⚠️ *SOLICITAÇÃO DE REATIVAÇÃO DE CONTA*\n\n` +
      `O cliente *${name}* (${phone}) enviou uma mensagem, mas a sua conta encontra-se inactiva.\n\n` +
      `Por favor entre em contacto com o cliente para reativar a conta se apropriado.`,
    agentUnavailable: (name, phone, reason) =>
      `🤖 *ASSISTENTE IA INDISPONÍVEL*\n\n` +
      `O cliente *${name}* (${phone}) enviou uma mensagem, mas o assistente IA não conseguiu responder (${AGENT_UNAVAILABLE_REASONS.pt[reason]}).\n\n` +
      `Por favor responda ao cliente directamente no WhatsApp.`,
    paymentProofAlert: (orderNumber, methodName, amount, customerPhone) =>
      `Comprovativo de pagamento recebido para o pedido ${orderNumber} (${methodName}, ${amount}) — cliente ${customerPhone}.`,
    inPersonPaymentAlert: (orderNumber, methodName, amount, customerPhone) =>
      `Pagamento presencial solicitado para o pedido ${orderNumber} (${methodName}, ${amount}) — cliente ${customerPhone}.`,
    supplierInquiryAlert: (customerPhone, query) => `Pedido a fornecedores de ${customerPhone}: ${query}`,
    supplierInquiry: (name, phone, vehicle, query, details) =>
      `🔍 *PEDIDO A FORNECEDORES*\n\n` +
      `Cliente: ${name} (${phone})\n` +
      `Viatura: ${vehicle}\n` +
      `Pedido: ${query}\n` +
      `Detalhes: ${details}`,
    aiBudgetAlert: (threshold, spend, budget, month) =>
      threshold >= 100
        ? `🚨 Limite do orçamento mensal da IA atingido (${spend} / ${budget} USD em ${month}). A IA fica em pausa até ao próximo mês ou até o orçamento ser aumentado.`
        : `⚠️ A utilização mensal da IA chegou a ${threshold}% (${spend} / ${budget} USD em ${month}).`,
    alertTitles: {
      orderStatus: 'Cliente pede o estado do pedido',
      supplierInquiry: 'Pedido a fornecedores',
      inactiveCustomer: 'Mensagem de cliente inactivo',
      agentUnavailable: 'Assistente IA indisponível',
      aiBudget: 'Orçamento da IA',
    },
    reminderDetail: (customerName) => `Lembrete · ${customerName} está à espera há 5 minutos`,
    inactiveCustomerDetail: () => 'O cliente enviou uma mensagem, mas a conta está inactiva. Contacte o cliente para a reactivar, se apropriado.',
    agentUnavailableDetail: (reason) =>
      `O assistente IA não conseguiu responder (${AGENT_UNAVAILABLE_REASONS.pt[reason]}). Responda ao cliente directamente no WhatsApp.`,
  },
};

const en: Messages = {
  /**
   * Generic fallback replies used across button/choice flows when the
   * customer's response doesn't match an expected option, or repeats one
   * already handled.
   */
  common: {
    accountInactive: () =>
      `⚠️ Your account is currently inactive. Our support team will reach out to you shortly.`,
    agentUnavailable: () =>
      `🙏 Thanks for your message! Our automatic assistant isn't available right now, but our team has been notified and will reply to you here shortly.`,
    agentTryAgain: () =>
      `🙏 Sorry, I couldn't process your message. Could you send it again in a moment?`,
    unexpectedFile: () =>
      `📎 We received your file, but we weren't expecting one.\n\n` +
      `Tell us in a message how we can help. If you want to add a vehicle, tap the button below 👇`,
    unexpectedFileButtons: ['Add vehicle'],
    customerFallbackName: 'Customer',
  },
  /**
   * Customer profile registration flow — welcome/greeting, name/NIF/address
   * collection prompts, and the hand-off into vehicle identification once
   * the profile is complete.
   */
  onboarding: {
    welcome: () =>
      `Hi! Welcome to Rede Peças, your Angolan automotive platform!\n\n` +
      `I'm Xico Peças, your assistant.\n\n` +
      `In our suppliers I will find you the best options — fast.\n\n` +
      `Parts  •  Lubricants  •  Accessories  •  Services\n\n` +
      `You'll save time, fuel, money and stress.\n\n` +
      `Let's get started! What's your name?`,
    mainMenuBody: (name) =>
      `👋 Hey again, *${name}*! Welcome back to *Rede Peças*. 😊\n\n` +
      `How can I help you today?`,
    mainMenuListButton: () => 'See options',
    mainMenuRows: { searchParts: '🔎 Search parts', orderStatus: '📦 Order status', addVehicle: '➕ Add vehicle' },
    switchLanguageOption: () => '🌐 Português',
    languageSwitched: () => `✅ Language changed to *English*.`,
  },
  /**
   * VIN-based vehicle identification — prompt for the chassis number,
   * NHTSA decode failure/retry handling, and confirm/already-registered
   * responses once a vehicle is decoded.
   */
  vin: {
    askVinPrompt: () =>
      `🔢 Great! Send me the chassis number (VIN) — 17 characters, found on the ` +
      `vehicle document or stamped on the chassis itself.`,
    identifying: () => `Give me just a second... 🔍`,
    decodeFailed: () =>
      `⚠️ Hmm, I wasn't able to identify that chassis number — \n` +
      `it might be a European or Japanese import not in the US database.\n\n` +
      `Want to try identifying your vehicle another way, or fill in the details manually?`,
    decodeFailedButtons: ['🔄 Try again', '✍️ Manual entry'],
    restartChoiceBody: () =>
      `No problem! How would you like to identify your vehicle? 👇`,
    invalidLength: (length) =>
      `⚠️ That doesn't look like a valid VIN — it has ${length} characters, but a VIN is always *17*.\n\n` +
      `Double-check the number and resend it, or choose another option below 👇`,
    modelUnknownNote: () => `model not identified`,
    confirmBody: (description) =>
      `Found it! Here's what came up:\n\n🚗 *${description}*\n\nIs this your car?`,
    confirmButtons: ['✅ Yes, that\'s mine', '❌ No, different car'],
    alreadyRegistered: (description) =>
      `It looks like this vehicle is already in your profile! 😊\n\n🚗 *${description}*\n\n` +
      `Would you like to search for a part for this car, or add a different vehicle?`,
    alreadyRegisteredButtons: ['🔍 Find a part', '➕ Different car'],
  },
  /**
   * Vehicle-document photo identification (Claude Vision extraction) —
   * prompts, download/processing errors, and the resulting
   * make/model confirmation.
   */
  document: {
    askPhotoPrompt: () =>
      `Perfect! Take a clear photo of your vehicle registration document (livrete or Vehicle Certificate) and send it here. 📄\n\n` +
      `Make sure the text is readable and well lit.`,
    received: () => `Got it, reading the document... 📖`,
    downloadFailed: () =>
      `⚠️ I couldn't download the image. Please try sending it again, ` +
      `or reply *"I don't have it"* to fill in the details manually.`,
    processingError: () =>
      `⚠️ Something went wrong processing the document. Please try again, ` +
      `or reply *"I don't have it"* to fill in the details manually.`,
    notRecognized: () =>
      `That image doesn't look like a vehicle document (registration/title).\n\n` +
      `You can send the chassis number (VIN) as text, try another photo, ` +
      `or reply *"I don't have it"* to fill in the details manually.`,
    invalid: () =>
      `I had trouble reading that image. It happens! 📸\n\n` +
      `A few tips:\n` +
      `• Make sure the document is well lit\n` +
      `• Hold the camera steady and close\n` +
      `• Avoid reflections or shadows on the text\n\n` +
      `Try again, or tap below to enter details manually.`,
    missingEssentialData: () =>
      `⚠️ I read the document but essential data is missing (make/model).\n\n` +
      `Please try another photo, or reply *"I don't have it"* to fill in the details manually.`,
    confirmBody: (description) =>
      `Here's what I found in the document:\n\n🚗 *${description}*\n\nIs this your car?`,
    licensePlateLabel: (plate) => `Plate: ${plate}`,
    chassisLabel: (vin) => `Chassis: ${vin}`,
    retryButtons: ['🔄 Try again', '✍️ Manual entry'],
  },
  /**
   * Product search and stock/order lifecycle messages — search results,
   * waitlist/restock notifications, related-service upsell, and
   * supplier stock-confirmation outcomes.
   */
  agent: {
    noStockFound: () =>
      `I searched everywhere but couldn't find that part in stock right now. 😔\n\n` +
      `I can add you to the waiting list and message you the moment it becomes available.\n\n` +
      `Want me to do that?`,
    noStockFoundButtons: ['✅ Yes, notify me', '❌ No, thanks'],
    optionNotFound: () =>
      `I couldn't identify which option you chose. Please reply with the number (e.g. 1, 2, or 3).`,
    waitlistConfirmed: (productName) =>
      `✅ Perfect! I'll let you know as soon as *${productName}* is available.`,
    waitlistDeclined: () => `No problem! 👍`,
    restockDeclined: () =>
      `No problem! 👍 If you need anything, just let us know — we're here to help.`,
    choiceExpired: () => `That option is no longer open. Tell me what you need and I'll help you. 🙂`,
    serviceOfferOne: (productName, serviceName, price) =>
      `🔧 Would you like us to install *${productName}*?\n\n*${serviceName}* — ${price}`,
    serviceOfferMany: (productName) =>
      `🔧 Would you like an installation service for *${productName}*? Choose one, or part only.`,
    serviceAddButton: (price) => `✅ Yes · ${price}`,
    servicePartOnly: () => `Part only`,
    serviceListButton: () => `View services`,
    restockNotification: (name, productName, vehicleSummary, price, supplier) =>
      `📦 Great news, ${name}! 🎉\n\n` +
      `The part you were waiting for is back in stock:\n\n` +
      `🔧 *${productName}*${vehicleSummary ? ` — ${vehicleSummary}` : ''}\n` +
      `💰 ${price} · ${supplier}\n\n` +
      `Want to order it now?`,
    restockNotificationButtons: ['✅ Order now', '❌ Not right now'],
    orderItemsSummary: (lines, total) => `🛒 *Your order*\n\n${lines.join('\n')}\n\n*Total: ${total}*`,
    confirmingAvailability: () =>
      `Great choice! 👍\n\n` +
      `Let me just confirm availability with the supplier before we proceed.\n\n` +
      `This usually takes a few minutes — I'll be right back! ⏳`,
    stockConfirmedIntro: (productNames, customerName) =>
      productNames.length === 1
        ? `Great news, ${customerName}! ✅\n\n` +
          `The supplier has confirmed *${productNames[0]}* is available and reserved for you.`
        : `Great news, ${customerName}! ✅\n\n` +
          `The supplier has confirmed these ${productNames.length} parts are available and reserved for you:\n\n` +
          productNames.map((name) => `• *${name}*`).join('\n'),
    stockConfirmationCourtesy: () =>
      `Sorry for the wait! 🙏\n\n` +
      `We're still confirming availability with the supplier.\n` +
      `As soon as we have confirmation, we'll continue right here on WhatsApp.\n\n` +
      `Thank you for your patience! 😊`,
    stockUnavailable: (productName, reference) =>
      `I'm sorry. 😔\n\n` +
      `The supplier just confirmed that *${productName}* (Ref: ${reference}) is no longer available.\n\n` +
      `No payment was taken — so there's nothing to worry about. 👍\n\n` +
      `Would you like me to search for an alternative?`,
    stockUnavailableButtons: ['✅ Alternatives', '❌ Join waitlist'],
    basketPartialAvailability: (availableNames, unavailableNames) =>
      `Good news — ${availableNames.join(', ')} ${availableNames.length > 1 ? 'are' : 'is'} available! ✅\n\n` +
      `⚠️ Unfortunately ${unavailableNames.join(', ')} ${unavailableNames.length > 1 ? "aren't" : "isn't"} available right now. Let me find some alternatives for you.`,
    basketNoneAvailableYet: (unavailableNames) =>
      `⚠️ Unfortunately ${unavailableNames.join(', ')} ${unavailableNames.length > 1 ? "aren't" : "isn't"} available right now. Let me find some alternatives for you.`,
    basketAllUnavailable: () =>
      `I'm sorry. 😔\n\nThe supplier confirmed that none of the items on this order are available right now.\n\nNo payment was taken — so there's nothing to worry about. 👍`,
    basketDeclinedNotice: (declinedNames) =>
      `No problem — I've moved forward without ${declinedNames.join(', ')}. 👍`,
    alternativesListBody: (productName, count) =>
      `Found ${count} alternative${count > 1 ? 's' : ''} for *${productName}*. Which one works for you? 👇`,
    alternativeSkipOption: () => `None, skip this item`,
    alternativeCheckingStock: (productName) =>
      `✅ You picked *${productName}*.\n\nLet me just confirm it's available with the supplier — I'll be right back! ⏳`,
    noAlternativesFound: (productName) =>
      `Sorry, I couldn't find any alternatives for *${productName}* right now. 😔\n\n` +
      `Would you like to join the waitlist? We'll message you as soon as it's available.`,
    searchListBody: (count, part, name) =>
      `Good news, ${name}! 🙌 I found ${count} option(s) for *${part}*. Which one works best for you? 👇`,
    searchListButton: () => 'View options',
  },
  /**
   * Order-level customer notices, currently just the payment-rejection
   * message sent when a submitted proof couldn't be confirmed.
   */
  order: {
    rejectedInPerson: (orderNumber) =>
      `We weren't able to complete the in-person payment for order ${orderNumber}. 😔\n\n` +
      `If you still want the order or think this is a mistake, just reply here and our team will help you. 👇`,
    rejected: (orderNumber) =>
      `Unfortunately we weren't able to confirm your payment for order ${orderNumber}. 😔\n\n` +
      `This can happen if the proof was unclear or the payment reference was missing.\n\n` +
      `If you think this is a mistake, just reply here and one of our team members will help you sort it out right away. 👇`,
    statusRequestAck: () =>
      `Thanks! 🙏\n\nOur support team will contact you shortly with the latest update on your order.\n\nThey're usually back within a few minutes during business hours (Mon–Sat, 8h–18h).`,
    statusNotFound: () =>
      `I couldn't find a paid order on file for your number yet. If you think this is a mistake, just reply here and one of our team members will help you out. 👇`,
  },
  orderProfile: {
    askCustomerTypeBody: (name) =>
      `Before I send your proforma, ${name}, I just need a few details for the invoice and delivery.\n\n` +
      `Are you buying as an *individual* or for a *company*?`,
    askCustomerTypeButtons: ['👤 Individual', '🏢 Company'],
    savedProfileSummary: (name, address, customerType, nif) =>
      `Delivering to your saved address, ${name}?\n\n` +
      `📍 ${address}\n` +
      (customerType === 'company' ? `🏢 Company${nif ? ` · NIF ${nif}` : ''}` : `👤 Individual${nif ? ` · NIF ${nif}` : ''}`),
    savedProfileUseButton: () => '✅ Yes, use this',
    savedProfileEditButton: () => '✏️ Update details',
    orderReviewSummary: (orderNumber, items, total, customerType, nif, address) =>
      `📋 *Order summary — ${orderNumber}*\n\n` +
      items.map((i) => `• ${i.description}${i.reference && i.reference !== '—' ? ` (Ref ${i.reference})` : ''} — ${i.price}`).join('\n') +
      `\n*Total: ${total}*\n\n` +
      `${customerType === 'company' ? '🏢 Company' : '👤 Individual'}${nif ? ` · NIF ${nif}` : ''}\n` +
      `📍 ${address}`,
  },
  /**
   * Payment flow — per-method instructions (bank transfer/deposit,
   * Multicaixa Express, mobile POS), method-selection prompts, proof
   * receipt/invalid handling, and the supplier delivery notice.
   */
  payment: {
    methods: {
      bankTransfer: {
        name: 'Bank Transfer',
        instructions: (orderNumber, amount) =>
          `🏦 *Bank Transfer*\n\n` +
          `Bank: Standard Bank\n` +
          `Account No.: 1006783199\n` +
          `IBAN: AO06 0060 0140 0100 6783 19914\n` +
          `Account holder: Rede Peças, Lda\n` +
          `Amount: *${amount}*\n` +
          `Reference: *${orderNumber}* _(required)_\n\n` +
          `After transferring, send the proof here (photo or PDF) and we'll take it from there. 📸`,
      },
      bankDeposit: {
        name: 'Bank Deposit',
        instructions: (orderNumber, amount) =>
          `🏧 *Bank Deposit*\n\n` +
          `Bank: Standard Bank\n` +
          `Account No.: 1006783199\n` +
          `IBAN: AO06 0060 0140 0100 6783 19914\n` +
          `Account holder: Rede Peças, Lda\n` +
          `Amount: *${amount}*\n` +
          `Reference: *${orderNumber}* _(write on the receipt)_\n\n` +
          `After the deposit, send a photo of the receipt here. 📸`,
      },
      multicaixaExpress: {
        name: 'Multicaixa Express',
        instructions: (orderNumber, amount) =>
          `📱 *Multicaixa Express*\n\n` +
          `Number: *+244 948 14 25 14*\n` +
          `Amount: *${amount}*\n` +
          `Reference: *${orderNumber}* _(put it in the description)_\n\n` +
          `After paying, send the confirmation screenshot here. 📸`,
      },
      mobilePOS: {
        name: 'Mobile POS Terminal',
        instructions: (orderNumber, amount) =>
          `💳 *Mobile POS*\n\n` +
          `A Rede Peças agent will come to you with the payment terminal.\n\n` +
          `Amount due: *${amount}*\n` +
          `Order: *${orderNumber}*\n\n` +
          `Our team will contact you to arrange the visit. 🚗`,
      },
    },
    askMethodBody: (orderNumber, amount) =>
      `💰 *How would you like to pay?*\n\n` +
      `Order: *${orderNumber}*\n` +
      `Amount: *${amount}*\n\n` +
      `Choose an option:\n\n` +
      `_If you choose Transfer/Deposit or Multicaixa Express, please use the Order Number as reference._`,
    askMethodButtons: ['🏦 Bank', '📱 Multicaixa', '💳 Mobile POS (TPA)'],
    proofReceivedCustomer: (customerName) =>
      `Got it, thank you ${customerName}! 🙏\n\n` +
      `We'll verify your payment and issue the official invoice shortly.\n\n` +
      `This usually takes under 30 minutes during business hours (Mon–Sat, 8h–18h).\n` +
      `We'll message you as soon as it's done! ⏳`,
    extraProofReceived: (orderNumber) =>
      `✅ We received this payment proof for order *${orderNumber}*.\n\n` +
      `Our team will check it and we'll message you as soon as the payment is confirmed. ⏳`,
    extraFileNotProof: (orderNumber) =>
      `⚠️ We couldn't confirm this file as a payment proof for order *${orderNumber}*.\n\n` +
      `If it is a payment proof, please send it again — photo or PDF, with the amount, date and reference clearly visible. 📸\n\n` +
      `If you wanted to add a vehicle, type *"add vehicle"* and choose the photo option.`,
    chooseMethodBeforeProof: (orderNumber) =>
      `We received your payment proof, but you still need to choose the payment method for order *${orderNumber}*.\n\n` +
      `Choose how you paid 👇 and then send the proof again.`,
    proofInvalid: () =>
      `⚠️ We weren't able to confirm this payment proof.\n\n` +
      `Please upload a valid payment proof again — photo or PDF, making sure it clearly shows ` +
      `the amount, date, and payment reference. 📸`,
    supplierDeliveryNotice: (productName, reference, quantity, orderNumber) =>
      `📦 *NEW ORDER CONFIRMED — REDE PEÇAS*\n\n` +
      `Please prepare the following item for delivery:\n\n` +
      `🔧 Part: *${productName}*\n` +
      `📋 Reference: ${reference}\n` +
      `🔢 Quantity: ${quantity}\n` +
      `📋 Order No.: *${orderNumber}*\n\n` +
      `The Rede Peças team will contact you to arrange pickup.\n` +
      `Thanks for the partnership! 🙏`,
  },
  /**
   * Static and templated text for the generated PDFs (proforma and final
   * invoice) plus the WhatsApp captions/notifications sent alongside them.
   */
  pdf: {
    proforma: {
      companyName: 'REDE PEÇAS',
      tagline: "Angola's Auto Parts Platform",
      phone: 'Tel: +244 900 000 000',
      email: 'Email: info@redepecas.ao',
      title: 'PROFORMA INVOICE',
      numberLabel: (orderNumber) => `No.: ${orderNumber}`,
      dateLabel: (date) => `Date: ${date}`,
      validityLabel: (date) => `Valid until: ${date}`,
      clientHeader: 'CLIENT',
      nameLabel: (name) => `Name: ${name}`,
      whatsappLabel: (phone) => `WhatsApp: ${phone}`,
      clientDataNote: '(Full details to be provided at time of payment)',
      tableDescription: 'Description',
      tableReference: 'Reference',
      tableQty: 'Qty',
      tableUnitPrice: 'Unit Price',
      tableTotal: 'Total',
      supplierLabel: (supplier) => `Supplier: ${supplier}`,
      totalDue: 'TOTAL DUE:',
      servicesHeader: () => 'Services',
      servicesTotal: () => 'Services total',
      paymentInstructionsHeader: 'PAYMENT INSTRUCTIONS',
      bankLine: '• Bank transfer (Standard Bank): Account No. 1006783199 · IBAN AO06 0060 0140 0100 6783 19914',
      multicaixaLine: '• Multicaixa Express: +244 948 14 25 14',
      referenceLine: (orderNumber) => `• Reference required on the transfer: ${orderNumber}`,
      afterPaymentLine: '• After payment, send proof to this WhatsApp',
      termsNote:
        'This proforma is valid for 48 hours. Stock is only reserved after payment is confirmed. ' +
        'Rede Peças acts as an intermediary between the customer and the supplier.',
      footer: "Rede Peças — Angola's Auto Parts Platform  |  info@redepecas.ao",
    },
    sendMessage: {
      documentCaption: (orderNumber) => `Proforma Invoice No. ${orderNumber} — Rede Peças`,
    },
    finalInvoice: {
      notification: (customerName) =>
        `Your payment has been confirmed, ${customerName}! ✅\n\n` +
        `Your official invoice is attached — keep it for your records.\n\n` +
        `Thank you for choosing Rede Peças.\n` +
        `We hope to see you again soon! 🙏 🚗`,
      documentCaption: (orderNumber) => `Commercial Invoice No. ${orderNumber} — Rede Peças \n\nAtt. Your AGT credited invoice will be sent at the time of the delivery.`,
      orderStatusButtonLabel: () => '📦 Order status',
    },
    invoice: {
      headerTitle: 'REDE PEÇAS - INVOICE',
      tagline: "Angola's Auto Parts Platform",
      nifLine: 'NIF: 5001234567 (AGT Certified)',
      title: 'COMMERCIAL INVOICE',
      numberLabel: (num) => `Invoice No.: ${num}`,
      dateLabel: (date) => `Issue Date: ${date}`,
      clientHeader: 'CLIENT',
      nameLabel: (name) => `Name: ${name}`,
      whatsappLabel: (phone) => `WhatsApp: ${phone}`,
      tableDescription: 'Description',
      tableReference: 'Reference',
      tableQty: 'Qty',
      tableUnitPrice: 'Unit Price',
      tableTotal: 'Total',
      defaultProductName: 'Auto Part',
      totalPaid: 'TOTAL PAID:',
      servicesHeader: () => 'Services',
      servicesTotal: () => 'Services total',
      agtStamp: 'Computer-processed. Issued in accordance with AGT Angola billing rules.',
    },
  },
  /**
   * Admin panel password-reset code, delivered to the admin's own
   * WhatsApp number.
   */
  adminAuth: {
    resetCode: (code) =>
      `🔐 Rede Peças admin panel password reset code: *${code}*\n\n` +
      `Valid for 10 minutes. If you didn't request this, ignore this message.`,
  },
  /**
   * Admin-facing WhatsApp push notifications and their reply
   * acknowledgments — stock confirmation, in-person payment requests,
   * and payment-proof approval/rejection.
   */
  admin: {
    stockConfirmationNeeded: (orderNumber, productName, reference, supplier, amount, customerName, customerPhone) =>
      `🔔 *STOCK CONFIRMATION NEEDED*\n\n` +
      `Order: *${orderNumber}* (NOT YET PAID)\n` +
      `Part: ${productName} · Ref: ${reference}\n` +
      `Supplier: ${supplier}\n` +
      `Amount: ${amount}\n` +
      `Customer: ${customerName} · ${customerPhone}\n\n` +
      `⚠️ Please confirm with the supplier that this item is physically available before the customer pays.\n\n` +
      `📲 Check the Rede Peças admin platform.`,
    confirmButtonLabel: () => '✅ Confirmed',
    unavailableButtonLabel: () => '⚠️ Unavailable',
    reminderBody: (customerName, productName, orderNumber) =>
      `⏰ *REMINDER — Customer is waiting*\n\n` +
      `${customerName} has been waiting 5 minutes for stock confirmation on:\n\n` +
      `${productName} · ${orderNumber}\n\n` +
      `Please confirm or decline ASAP on the Rede Peças admin platform.`,
    confirmedAck: (orderNumber) => `✅ Stock confirmed for order *${orderNumber}*. The customer first answers the installation and delivery questions, then gets the proforma and payment options.`,
    unavailableAck: (orderNumber) => `⚠️ Order *${orderNumber}* marked unavailable. Customer has been notified.`,
    itemRecordedWaitingOnOthers: (orderNumber) =>
      `✅ Recorded for order *${orderNumber}*. Still waiting on your call on the other item(s) in this order — nothing has been sent to the customer yet.`,
    itemRecordedAlternativeSearch: (orderNumber) =>
      `✅ Recorded for order *${orderNumber}*. The customer is now picking an alternative for the unavailable item(s) — the proforma will only go out after that.`,
    itemRecordedAllUnavailable: (orderNumber) =>
      `⚠️ Every item on order *${orderNumber}* turned out unavailable. Customer has been notified — no proforma was sent.`,
    alreadyHandled: (orderNumber) => `Order *${orderNumber}* was already handled — nothing to do.`,
    useButtonsPrompt: () => `Please use the buttons on the stock-confirmation message. 👆`,
    approvePaymentButtonLabel: () => '✅ Approve',
    rejectPaymentButtonLabel: () => '❌ Reject',
    paymentApprovedAck: (orderNumber) => `✅ Approved! Invoice sent to the customer for order *${orderNumber}*.`,
    paymentRejectedAck: (orderNumber) => `❌ Order *${orderNumber}* rejected. Customer has been notified.`,
    inPersonPaymentRequested: (orderNumber, methodName, amount, customerName, customerPhone, address) =>
      `💳 *IN-PERSON PAYMENT REQUESTED*\n\n` +
      `Order: *${orderNumber}*\n` +
      `Method: ${methodName}\n` +
      `Amount: ${amount}\n` +
      `Customer: ${customerName} · ${customerPhone}\n` +
      `Address: ${address}\n\n` +
      `Take the terminal to the customer, then approve below once the payment is received.`,
    paymentProofReceived: (orderNumber, methodName, amount, customerName, customerPhone) =>
      `🧾 *PAYMENT PROOF RECEIVED*\n\n` +
      `Order: *${orderNumber}*\n` +
      `Method: ${methodName}\n` +
      `Amount: ${amount}\n` +
      `Customer: ${customerName} · ${customerPhone}\n\n` +
      `Review the attached proof, then:\n` +
      `✅ Approve & Issue Invoice\n` +
      `❌ Reject — Invalid Payment`,
    orderStatusRequested: (orderNumber, placedDate, status, partsSummary, amountPaid, customerName, customerPhone, address) =>
      `📦 *ORDER STATUS REQUEST*\n\n` +
      `Please contact this customer — they want an update on their order.\n\n` +
      `Order: *${orderNumber}*\n` +
      `Placed: ${placedDate}\n` +
      `Status: ${status}\n\n` +
      `Parts:\n${partsSummary}\n\n` +
      `Amount paid: ${amountPaid}\n` +
      `Customer: ${customerName} · ${customerPhone}\n` +
      `Address: ${address}`,
    inactiveCustomerAttempt: (name, phone) =>
      `⚠️ *ACCOUNT REACTIVATION REQUEST*\n\n` +
      `Customer *${name}* (${phone}) sent a message, but their account is currently inactive.\n\n` +
      `Please contact the customer to reactivate their account if appropriate.`,
    agentUnavailable: (name, phone, reason) =>
      `🤖 *AI ASSISTANT UNAVAILABLE*\n\n` +
      `Customer *${name}* (${phone}) sent a message, but the AI assistant couldn't answer (${AGENT_UNAVAILABLE_REASONS.en[reason]}).\n\n` +
      `Please reply to the customer directly on WhatsApp.`,
    paymentProofAlert: (orderNumber, methodName, amount, customerPhone) =>
      `Payment proof received for order ${orderNumber} (${methodName}, ${amount}) — customer ${customerPhone}.`,
    inPersonPaymentAlert: (orderNumber, methodName, amount, customerPhone) =>
      `In-person payment requested for order ${orderNumber} (${methodName}, ${amount}) — customer ${customerPhone}.`,
    supplierInquiryAlert: (customerPhone, query) => `Supplier inquiry from ${customerPhone}: ${query}`,
    supplierInquiry: (name, phone, vehicle, query, details) =>
      `🔍 *SUPPLIER INQUIRY*\n\n` +
      `Customer: ${name} (${phone})\n` +
      `Vehicle: ${vehicle}\n` +
      `Requested: ${query}\n` +
      `Details: ${details}`,
    aiBudgetAlert: (threshold, spend, budget, month) =>
      threshold >= 100
        ? `🚨 AI monthly budget limit reached (${spend} / ${budget} USD for ${month}). AI calls are paused until next month or a budget increase.`
        : `⚠️ AI monthly usage reached ${threshold}% (${spend} / ${budget} USD for ${month}).`,
    alertTitles: {
      orderStatus: 'Customer asked for order status',
      supplierInquiry: 'Supplier inquiry',
      inactiveCustomer: 'Message from an inactive customer',
      agentUnavailable: 'AI assistant unavailable',
      aiBudget: 'AI budget',
    },
    reminderDetail: (customerName) => `Reminder · ${customerName} has been waiting 5 minutes`,
    inactiveCustomerDetail: () => 'The customer sent a message, but their account is inactive. Contact them to reactivate it if appropriate.',
    agentUnavailableDetail: (reason) =>
      `The AI assistant could not answer (${AGENT_UNAVAILABLE_REASONS.en[reason]}). Reply to the customer directly on WhatsApp.`,
  },
};

/**
 * Fixed, locale-independent message set used for paths that are
 * deliberately not customer-locale-aware (the supplier delivery notice and
 * in-panel alerts). WhatsApp pushes to admins use each admin's own locale.
 */
export const t: Messages = en;

export const DEFAULT_LOCALE: 'pt' | 'en' = 'pt';

/**
 * Resolves the message set for a given customer-facing locale, falling
 * back to Portuguese for any value other than 'en'.
 */
export function getMessages(locale: 'pt' | 'en'): Messages {
  return locale === 'en' ? en : pt;
}
