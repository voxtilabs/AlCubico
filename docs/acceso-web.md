# Acceso web de AlCubico

La maqueta de inicio de sesion y registro esta en `site/acceso/` y se incluye
en el artefacto `dist/acceso/`. La vista de registro usa `#registro`. No crea
cuentas ni restringe el acceso a otras rutas.

En `al3.voxtilabs.cl`, el sitio de Nginx sirve `/var/www/al3-public`. El
bloque existente para ese dominio redirige solo la ruta raiz a la maqueta:

```nginx
location = / {
    return 302 /acceso/;
}
```

La bandeja existente se conserva en `/index.html`. El paso de publicacion
del Jenkinsfile usa otro directorio para el staging tecnico; archivar
`dist/acceso/` no actualiza por si solo el sitio publico de AL3.
