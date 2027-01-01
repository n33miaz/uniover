/**
 * Os arquivos de instalação que o site serve prontos (`/conectar/uniover.exe`, `/conectar/conectar-uniover.cmd`,
 * `/instalar/uniover.apk`): não são telas do app. O worker os deixa ir à rede e a janela instalada que recebe o link deles
 * baixa o arquivo.
 */
export const INSTALLER_FILE_PATH = /^\/(?:conectar\/.+\.(?:cmd|exe)|instalar\/.+\.apk)$/;

/** O nome com que o conector é salvo: o do produto, como o do instalador. O endereço dele não muda. */
export const CONNECTOR_FILE = 'uniover.cmd';
