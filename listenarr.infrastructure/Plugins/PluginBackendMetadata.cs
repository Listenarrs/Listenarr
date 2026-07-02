/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using Listenarr.Application.Plugins.Contracts;

namespace Listenarr.Infrastructure.Plugins;

/// <summary>Inspect managed package metadata without loading a staged assembly into the host.</summary>
internal static class PluginBackendMetadata
{
    internal sealed record BackendAssembly(string Path, Guid ModuleId, bool HasEntry);

    public static IReadOnlyList<BackendAssembly> Inspect(IReadOnlyList<string> assemblies, CancellationToken ct)
    {
        var result = new List<BackendAssembly>(assemblies.Count);
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var path in assemblies)
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                using var file = File.OpenRead(path);
                using var image = new PEReader(file);
                // Managed .dll files can also have a console entry point. The CLR metadata and
                // plugin contract determine eligibility, independent of the native PE DLL flag.
                if (!image.HasMetadata
                    || image.PEHeaders.SectionHeaders.Any(s => s.PointerToRawData < 0 || s.SizeOfRawData < 0
                        || s.PointerToRawData > file.Length - s.SizeOfRawData))
                {
                    throw new BadImageFormatException();
                }

                var metadata = image.GetMetadataReader();
                if (!metadata.IsAssembly || !names.Add(metadata.GetString(metadata.GetAssemblyDefinition().Name)))
                {
                    throw new BadImageFormatException();
                }

                result.Add(new BackendAssembly(path, metadata.GetGuid(metadata.GetModuleDefinition().Mvid),
                    HasEntry(metadata, ct)));
            }
            catch (Exception ex) when (ex is BadImageFormatException or IOException or UnauthorizedAccessException)
            {
                throw new PluginException("The package contains an invalid or unreadable backend assembly.");
            }
        }

        if (result.Count > 0 && !result.Any(assembly => assembly.HasEntry))
        {
            throw new PluginException("No public IListenarrPlugin entry with a parameterless constructor was found.");
        }

        return result;
    }

    private static bool HasEntry(MetadataReader metadata, CancellationToken ct)
    {
        // Match the SDK's binary identity. Infrastructure cannot reference the API project.
        var contracts = new HashSet<EntityHandle>();
        foreach (var handle in metadata.TypeReferences)
        {
            ct.ThrowIfCancellationRequested();
            var reference = metadata.GetTypeReference(handle);
            if (metadata.StringComparer.Equals(reference.Name, "IListenarrPlugin")
                && metadata.StringComparer.Equals(reference.Namespace, "Listenarr.Api.Plugins")
                && reference.ResolutionScope.Kind == HandleKind.AssemblyReference
                && metadata.StringComparer.Equals(metadata.GetAssemblyReference(
                    (AssemblyReferenceHandle)reference.ResolutionScope).Name, "Listenarr.Api"))
            {
                contracts.Add(handle);
            }
        }

        if (contracts.Count == 0)
        {
            return false;
        }

        foreach (var handle in metadata.TypeDefinitions)
        {
            ct.ThrowIfCancellationRequested();
            var type = metadata.GetTypeDefinition(handle);
            if ((type.Attributes & TypeAttributes.Abstract) == 0 && type.GetGenericParameters().Count == 0
                && IsExported(metadata, handle) && ImplementsContract(metadata, handle, contracts, ct)
                && type.GetMethods().Any(method => IsPublicDefaultConstructor(metadata, method)))
            {
                return true;
            }
        }

        return false;
    }

    private static bool IsExported(MetadataReader metadata, TypeDefinitionHandle handle)
    {
        var seen = new HashSet<TypeDefinitionHandle>();
        while (!handle.IsNil && seen.Add(handle))
        {
            var type = metadata.GetTypeDefinition(handle);
            var visibility = type.Attributes & TypeAttributes.VisibilityMask;
            if (visibility != TypeAttributes.NestedPublic)
            {
                return visibility == TypeAttributes.Public;
            }

            handle = type.GetDeclaringType();
        }

        return false;
    }

    private static bool ImplementsContract(
        MetadataReader metadata, TypeDefinitionHandle handle, HashSet<EntityHandle> contracts, CancellationToken ct)
    {
        // Follow same-assembly bases and interfaces without resolving or executing any dependency.
        var pending = new Stack<EntityHandle>();
        var visited = new HashSet<EntityHandle>();
        pending.Push(handle);
        while (pending.TryPop(out var current))
        {
            ct.ThrowIfCancellationRequested();
            if (contracts.Contains(current))
            {
                return true;
            }

            if (current.Kind == HandleKind.TypeSpecification)
            {
                current = LocalGenericDefinition(metadata, (TypeSpecificationHandle)current);
            }

            if (current.IsNil || current.Kind != HandleKind.TypeDefinition || !visited.Add(current))
            {
                continue;
            }

            var type = metadata.GetTypeDefinition((TypeDefinitionHandle)current);
            if (type.BaseType.Kind is HandleKind.TypeDefinition or HandleKind.TypeSpecification)
            {
                pending.Push(type.BaseType);
            }

            foreach (var implementation in type.GetInterfaceImplementations())
            {
                pending.Push(metadata.GetInterfaceImplementation(implementation).Interface);
            }
        }

        return false;
    }

    private static EntityHandle LocalGenericDefinition(MetadataReader metadata, TypeSpecificationHandle handle)
    {
        // A base such as PluginBase<Options> is a TypeSpec. Only the local generic definition
        // owns the interface list. Never resolve type arguments or references in other files.
        var signature = metadata.GetBlobReader(metadata.GetTypeSpecification(handle).Signature);
        if (signature.ReadSignatureTypeCode() != SignatureTypeCode.GenericTypeInstance
            || signature.ReadSignatureTypeCode() != SignatureTypeCode.TypeHandle)
        {
            return default;
        }

        var definition = signature.ReadTypeHandle();
        var arity = signature.ReadCompressedInteger();
        return !definition.IsNil && definition.Kind == HandleKind.TypeDefinition
            && arity > 0 && signature.RemainingBytes >= arity
            && metadata.GetTypeDefinition((TypeDefinitionHandle)definition).GetGenericParameters().Count == arity
            ? definition : default;
    }

    private static bool IsPublicDefaultConstructor(MetadataReader metadata, MethodDefinitionHandle handle)
    {
        var method = metadata.GetMethodDefinition(handle);
        if (!metadata.StringComparer.Equals(method.Name, ".ctor")
            || (method.Attributes & (MethodAttributes.MemberAccessMask | MethodAttributes.Static)) != MethodAttributes.Public)
        {
            return false;
        }

        var signature = metadata.GetBlobReader(method.Signature);
        var header = signature.ReadSignatureHeader();
        return header.IsInstance && !header.IsGeneric && signature.ReadCompressedInteger() == 0
            && signature.ReadSignatureTypeCode() == SignatureTypeCode.Void && signature.RemainingBytes == 0;
    }
}
